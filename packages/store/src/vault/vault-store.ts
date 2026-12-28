import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { VaultEntrySummary, VaultSystemKind } from '@oide/protocol';
import type { z } from 'zod';
import type { Database } from '../db.js';
import { newId, type Row } from '../util.js';
import { KEY_BYTES, keyFromCode, keyFromPassphrase, newRecoveryCode, nonceOf, readRecoveryCode, SCRYPT_COST, seal, unseal, type BlobPlace, type ScryptCost } from './crypto.js';
import { StoredVaultEntry, summaryOf, VaultEntryContent, type VaultEntry, type VaultEntryInput, type VaultEntryPatch } from './entries.js';
import { VaultError } from './errors.js';
import { StoredVaultGrant, type VaultGrant } from './grants.js';
import { passphraseSlot, recoverySlot, VaultHeader } from './header.js';
import { VaultLog } from './log.js';
import { StoredVaultRequest, type VaultOpenRequest } from './requests.js';
import { isNote, movedRow, REMOVED, removedRow, StoredVaultSystem, type VaultSystemRow, type VaultSystemUser } from './system.js';

export type VaultState = 'none' | 'locked' | 'open';

/**
 * The Vault's storage (ADR 0068, wiki vault.md): credentials encrypted with a random vault key that is on disk only
 * wrapped, by a passphrase and by a recovery code. While open, the key is in this object and nowhere else.
 * It shares nothing with `SecretStore`, whose key an agent on a server can read.
 *
 * What needs a passphrase or code runs one at a time (each try takes 128 MB). `lock` never waits: it also ends an
 * unlock that is still under way.
 */
export class VaultStore {
  private key: Buffer | undefined;
  private openedWith: 'passphrase' | 'code' | undefined;
  /** Goes up at each `lock`, so an unlock that began before it does not open the Vault after it. */
  private locks = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly cost: ScryptCost;
  /**
   * The blobs of entries and access that were replaced or removed since oIDE started, by nonce. Any program of this OS user
   * can write to the database and put one back, which would undo a revoke: it then reads as damaged.
   */
  private readonly over = new Set<string>();
  private readonly now: () => number;
  /** The audit log. The callers write to it: the store does not know who asked, or why. */
  readonly log: VaultLog;

  /** `scryptCost` is for tests, which would otherwise wait for every passphrase. */
  constructor(
    private readonly d: Database,
    opts: { scryptCost?: ScryptCost; now?: () => number } = {},
  ) {
    this.cost = opts.scryptCost ?? SCRYPT_COST;
    this.now = opts.now ?? Date.now;
    this.log = new VaultLog(d, { current: () => this.key, require: () => this.requireKey() }, this.now);
  }

  state(): VaultState {
    if (this.key) return 'open';
    return this.d.db.prepare('SELECT 1 FROM vault_header').get() ? 'locked' : 'none';
  }

  /** Makes the Vault and leaves it open. The recovery code is given here once and kept nowhere. */
  create(passphrase: string): Promise<{ recoveryCode: string }> {
    const locks = this.locks;
    return this.inTurn(async () => {
      this.checkNew();
      checkPassphraseText(passphrase);
      const key = randomBytes(KEY_BYTES);
      try {
        const recoveryCode = newRecoveryCode();
        const header: VaultHeader = {
          format: 1,
          createdAt: this.now(),
          passphrase: await passphraseSlot(() => key, passphrase, this.cost),
          recovery: recoverySlot(key, readRecoveryCode(recoveryCode)!),
        };
        this.assertNotLockedSince(locks);
        this.d.transaction(() => {
          this.checkNew();
          this.d.db.prepare('INSERT INTO vault_header (id, data) VALUES (1, ?)').run(JSON.stringify(header));
          this.log.start(key);
        });
        this.open(key, 'passphrase');
        return { recoveryCode };
      } catch (e) {
        key.fill(0);
        throw e;
      }
    });
  }

  unlock(passphrase: string): Promise<void> {
    const locks = this.locks;
    return this.inTurn(async () => {
      const key = await this.keyByPassphrase(passphrase);
      this.openUnlessLockedSince(locks, key, 'passphrase');
    });
  }

  /** Opens with the recovery code; `setPassphrase` is allowed from then until it is used or the Vault is locked. */
  unlockWithCode(code: string): Promise<void> {
    const locks = this.locks;
    return this.inTurn(async () => {
      const key = this.keyByCode(code);
      this.openUnlessLockedSince(locks, key, 'code');
    });
  }

  /** Overwrites the vault key. Reads and writes of entries fail until the next unlock. */
  lock(): void {
    this.locks++;
    this.key?.fill(0);
    this.key = undefined;
    this.openedWith = undefined;
    this.log.forget();
  }

  /**
   * Removes a locked Vault with everything it holds, without its passphrase: whose Vault it is was asked before this. First
   * the whole database is copied, and nothing is removed when that fails. Returns the path of the copy, which opens with the
   * passphrase and the code of this Vault.
   */
  removeAll(): string {
    const state = this.state();
    if (state === 'none') throw noVault();
    if (state === 'open') throw new VaultError('unlocked', 'The Vault is unlocked. Lock it before you remove it.');
    const copy = this.d.backup('removed-vault');
    // By name, so that a table a later version adds is not left behind: `checkNew` would then refuse a new Vault.
    const tables = this.d.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'vault_*'").all() as Row[];
    this.change(() => {
      for (const { name } of tables) this.d.db.exec(`DELETE FROM "${String(name)}"`);
    });
    this.log.drop();
    // Also ends an unlock under way: it read the header of the Vault that is gone.
    this.lock();
    return copy;
  }

  /** A new passphrase after opening with the recovery code; the old one stops working, the code stays. */
  setPassphrase(passphrase: string): Promise<void> {
    return this.inTurn(async () => {
      this.requireKey();
      if (this.openedWith !== 'code') throw new VaultError('needs_code', 'Open the Vault with the recovery code to set a new passphrase.');
      checkPassphraseText(passphrase);
      const slot = await passphraseSlot(() => this.requireKey(), passphrase, this.cost);
      this.saveHeader({ ...this.header(), passphrase: slot });
      this.openedWith = 'passphrase';
    });
  }

  /** A new recovery code, given once; the old one stops working. Needs the Vault open and its passphrase. */
  replaceRecoveryCode(passphrase: string): Promise<{ recoveryCode: string }> {
    return this.inTurn(async () => {
      this.requireKey();
      (await this.keyByPassphrase(passphrase)).fill(0);
      const recoveryCode = newRecoveryCode();
      this.saveHeader({ ...this.header(), recovery: recoverySlot(this.requireKey(), readRecoveryCode(recoveryCode)!) });
      return { recoveryCode };
    });
  }

  /** Whether this is the open Vault's passphrase. Fails while locked: there, `unlock` is the check. */
  checkPassphrase(passphrase: string): Promise<boolean> {
    return this.inTurn(async () => {
      this.requireKey();
      try {
        (await this.keyByPassphrase(passphrase)).fill(0);
      } catch (e) {
        if (e instanceof VaultError && e.code === 'wrong_passphrase') return false;
        throw e;
      }
      this.requireKey();
      return true;
    });
  }

  /** Every entry without its secret, by name, and the ids of rows that cannot be read (`removeEntry` takes them). */
  listEntries(): { entries: VaultEntrySummary[]; damaged: string[] } {
    const key = this.requireKey();
    const entries: VaultEntrySummary[] = [];
    const damaged: string[] = [];
    for (const r of this.d.db.prepare('SELECT id, data FROM vault_entries').all() as Row[]) {
      const id = String(r.id);
      try {
        entries.push(summaryOf(unsealEntry(key, id, this.currentEntry(id, r.data))));
      } catch {
        damaged.push(id);
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt);
    return { entries, damaged };
  }

  /** One entry with its secret. */
  readEntry(id: string): VaultEntry {
    const key = this.requireKey();
    const r = this.d.db.prepare('SELECT data FROM vault_entries WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw notFound();
    return unsealEntry(key, id, this.currentEntry(id, r.data));
  }

  addEntry(input: VaultEntryInput): VaultEntrySummary {
    const key = this.requireKey();
    const entry = parseEntry(input);
    const id = newId();
    const at = this.now();
    this.d.db.prepare('INSERT INTO vault_entries (id, data) VALUES (?, ?)').run(id, sealJson(key, { table: 'vault_entries', id }, { createdAt: at, updatedAt: at, entry } satisfies StoredVaultEntry));
    return summaryOf({ ...entry, id, createdAt: at, updatedAt: at });
  }

  updateEntry(id: string, patch: VaultEntryPatch): VaultEntrySummary {
    const key = this.requireKey();
    return this.d.transaction(() => {
      const old = this.readEntry(id);
      const hosts = patch.hosts ?? old.hosts;
      const hostKeys = old.kind === 'ssh-key' ? (patch.hostKeys ?? old.hostKeys).filter((k) => hosts.includes(k.host)) : [];
      const entry = parseEntry({
        kind: old.kind,
        name: patch.name ?? old.name,
        note: patch.note ?? old.note,
        hosts,
        commands: patch.commands ?? old.commands,
        secret: patch.secret ?? old.secret,
        ...(old.kind === 'ssh-key' ? { hostKeys } : {}),
      });
      // Host keys alone are oIDE's doing: the person did not change the entry.
      const at = Object.keys(patch).some((k) => k !== 'hostKeys') ? this.now() : old.updatedAt;
      const before = this.blobOf('vault_entries', id);
      this.d.db.prepare('UPDATE vault_entries SET data = ? WHERE id = ?').run(sealJson(key, { table: 'vault_entries', id }, { createdAt: old.createdAt, updatedAt: at, entry } satisfies StoredVaultEntry), id);
      this.retire(before);
      return summaryOf({ ...entry, id, createdAt: old.createdAt, updatedAt: at });
    });
  }

  /** Its grants go with it. False when there is no such entry. Database backups may still hold the encrypted row. */
  removeEntry(id: string): boolean {
    this.requireKey();
    return this.d.transaction(() => {
      for (const g of this.listGrants().grants) if (g.entry === id) this.removeGrant(g.id);
      return this.remove('vault_entries', id);
    });
  }

  /** Access that lasts, oldest first, and the ids of rows that cannot be read (`removeGrant` takes them). */
  listGrants(): { grants: VaultGrant[]; damaged: string[] } {
    const key = this.requireKey();
    const grants: VaultGrant[] = [];
    const damaged: string[] = [];
    for (const r of this.d.db.prepare('SELECT id, data FROM vault_grants').all() as Row[]) {
      const id = String(r.id);
      try {
        grants.push({ ...unsealJson(key, { table: 'vault_grants', id }, this.current(r.data), StoredVaultGrant), id });
      } catch {
        damaged.push(id);
      }
    }
    grants.sort((a, b) => a.at - b.at);
    return { grants, damaged };
  }

  /** The caller checks that the entry, the agent and the project are there, and who may do this. */
  addGrant({ entry, holder }: Pick<VaultGrant, 'entry' | 'holder'>): VaultGrant {
    const key = this.requireKey();
    const id = newId();
    const stored: StoredVaultGrant = { at: this.now(), entry, holder };
    this.d.db.prepare('INSERT INTO vault_grants (id, data) VALUES (?, ?)').run(id, sealJson(key, { table: 'vault_grants', id }, stored));
    return { ...stored, id };
  }

  /** False when there is no such grant. */
  removeGrant(id: string): boolean {
    this.requireKey();
    return this.remove('vault_grants', id);
  }

  /** Requests that were open, oldest first, so that a restart loses none, and the ids of rows that cannot be read. */
  listRequests(): { requests: VaultOpenRequest[]; damaged: string[] } {
    const key = this.requireKey();
    const requests: VaultOpenRequest[] = [];
    const damaged: string[] = [];
    for (const r of this.d.db.prepare('SELECT id, data FROM vault_requests').all() as Row[]) {
      const id = String(r.id);
      try {
        requests.push({ ...unsealJson(key, { table: 'vault_requests', id }, r.data, StoredVaultRequest), id });
      } catch {
        damaged.push(id);
      }
    }
    requests.sort((a, b) => a.at - b.at);
    return { requests, damaged };
  }

  addRequest({ id, ...stored }: VaultOpenRequest): void {
    const key = this.requireKey();
    this.d.db.prepare('INSERT INTO vault_requests (id, data) VALUES (?, ?)').run(id, sealJson(key, { table: 'vault_requests', id }, stored satisfies z.infer<typeof StoredVaultRequest>));
  }

  /** Also while locked: an agent can go away then, and a request only asks. False when there is no such request. */
  removeRequest(id: string): boolean {
    return this.d.db.prepare('DELETE FROM vault_requests WHERE id = ?').run(id).changes > 0;
  }

  // ---------------------------------------------------------------- what oIDE keeps for itself
  // Nothing above reads these rows, and nothing here reads an entry. Unlike there, each step writes its own log row: the
  // log also says which write of a row is the newest one, so a row from before it that is put back does not count.

  /** Whether there is such a row. Also while locked, when it may turn out to be damaged. */
  hasSystem(id: string): boolean {
    return !isNote(id) && this.d.db.prepare('SELECT 1 FROM vault_system WHERE id = ?').get(id) !== undefined;
  }

  /** Whether the person moved this kind into the Vault. While it is locked, any program could have removed the row that says so. */
  hasMoved(kind: VaultSystemKind): boolean {
    const state = this.state();
    if (state === 'open') return this.log.seen().moved.has(kind);
    return state === 'locked' && this.d.db.prepare('SELECT 1 FROM vault_system WHERE id = ?').get(movedRow(kind)) !== undefined;
  }

  /** From now on this kind is kept in the Vault. */
  setMoved(kind: VaultSystemKind): void {
    const key = this.requireKey();
    const id = movedRow(kind);
    this.change(() => {
      const stored = { rev: newId(), at: this.now(), name: kind, values: {} } satisfies z.infer<typeof StoredVaultSystem>;
      this.d.db.prepare('INSERT OR REPLACE INTO vault_system (id, data) VALUES (?, ?)').run(id, sealJson(key, { table: 'vault_system', id }, stored));
      this.log.append({ kind: 'system', action: 'moved', what: kind });
    });
  }

  /** Every one without its values, by name, and the ids of those that cannot be read or are missing. */
  listSystem(): { entries: Array<Omit<VaultSystemRow, 'values'>>; damaged: string[] } {
    this.requireKey();
    const ids = (this.d.db.prepare('SELECT id FROM vault_system').all() as Row[]).map((r) => String(r.id)).filter((id) => !isNote(id));
    const lost = [...this.log.seen().system].flatMap(([id, rev]) => (rev !== undefined && !ids.includes(id) ? [id] : []));
    const entries: Array<Omit<VaultSystemRow, 'values'>> = [];
    const damaged: string[] = lost;
    for (const id of ids) {
      try {
        const { values: _values, ...entry } = this.readSystem(id);
        entries.push(entry);
      } catch {
        damaged.push(id);
      }
    }
    entries.sort((a, b) => a.name.localeCompare(b.name) || a.at - b.at);
    return { entries, damaged };
  }

  /** With its values. The log says nothing of it: `useSystem` is for a use. */
  readSystem(id: string): VaultSystemRow {
    const key = this.requireKey();
    const r = this.d.db.prepare('SELECT data FROM vault_system WHERE id = ?').get(id) as Row | undefined;
    if (!r || isNote(id)) throw notFound();
    const { rev, ...stored } = unsealJson(key, { table: 'vault_system', id }, r.data, StoredVaultSystem);
    if (this.log.seen().system.get(id) !== rev) throw new VaultError('damaged', 'This part of the Vault was put back after it was changed or removed. It does not count.');
    return { ...stored, id };
  }

  /** Reads it for an agent that starts with it, or for the person (no `agent`). What cannot be logged is not read. */
  useSystem(id: string, agent?: VaultSystemUser): VaultSystemRow {
    const entry = this.readSystem(id);
    this.log.append({ kind: 'system', action: 'used', entry: { id, name: entry.name }, ...(agent ? { agent } : {}) });
    return entry;
  }

  /** Adds it, or replaces what it held. */
  putSystem(id: string, { name, values }: Pick<VaultSystemRow, 'name' | 'values'>): void {
    const key = this.requireKey();
    if (isNote(id)) throw new VaultError('invalid', 'That is not an entry.');
    this.change(() => {
      const rev = newId();
      const action = this.hasSystem(id) ? 'replaced' : 'added';
      const stored = { rev, at: this.now(), name, values } satisfies z.infer<typeof StoredVaultSystem>;
      this.d.db.prepare('INSERT OR REPLACE INTO vault_system (id, data) VALUES (?, ?)').run(id, sealJson(key, { table: 'vault_system', id }, stored));
      this.log.append({ kind: 'system', action, entry: { id, name }, rev });
    });
  }

  /** Also while locked: the log then gets its row at the next unlock, also after a restart, without the name. False when there is none. */
  removeSystem(id: string): boolean {
    if (this.state() === 'none' || isNote(id)) return false;
    let name: string | undefined;
    try {
      name = this.readSystem(id).name;
    } catch {
      // Locked, damaged or lost: it can still go.
    }
    return this.change(() => {
      const removed = this.d.db.prepare('DELETE FROM vault_system WHERE id = ?').run(id).changes > 0;
      // The log may know it still when its row was taken away outside oIDE.
      if (!removed && !(this.key && this.log.seen().system.get(id) !== undefined)) return false;
      if (!this.key) this.d.db.prepare('INSERT OR REPLACE INTO vault_system (id, data) VALUES (?, ?)').run(removedRow(id), Buffer.from(String(this.now())));
      this.log.append({ kind: 'system', action: 'removed', entry: { id, ...(name ? { name } : {}) } });
      return true;
    });
  }

  /**
   * Runs changes of entries together with the log rows about them: all or none. SQLite then overwrites what they replace
   * or remove, where it would only mark the place as free, and the write-ahead log is emptied, which still held it.
   */
  change<T>(work: () => T): T {
    const { db } = this.d;
    const pragma = (name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get() as Row)[0]);
    const [secureDelete, busyTimeout] = [pragma('secure_delete'), pragma('busy_timeout')];
    db.exec('PRAGMA secure_delete = ON');
    const over = new Set(this.over);
    let result: T;
    try {
      result = this.d.transaction(work);
    } catch (e) {
      // Nothing was changed, so what was there counts again.
      for (const nonce of this.over) if (!over.has(nonce)) this.over.delete(nonce);
      // It may have read rows that are gone now.
      this.log.forget();
      throw e;
    } finally {
      db.exec(`PRAGMA secure_delete = ${secureDelete}`);
    }
    try {
      // Without waiting for another program that reads the database: the next checkpoint does the rest.
      db.exec('PRAGMA busy_timeout = 0');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Inside a transaction of the caller, for one. The change itself is saved.
    } finally {
      db.exec(`PRAGMA busy_timeout = ${busyTimeout}`);
    }
    return result;
  }

  private blobOf(table: 'vault_entries' | 'vault_grants', id: string): unknown {
    return (this.d.db.prepare(`SELECT data FROM ${table} WHERE id = ?`).get(id) as Row | undefined)?.data;
  }

  private remove(table: 'vault_entries' | 'vault_grants', id: string): boolean {
    const before = this.blobOf(table, id);
    const removed = this.d.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes > 0;
    this.retire(before);
    return removed;
  }

  private retire(blob: unknown): void {
    const nonce = nonceOf(blob);
    if (nonce !== undefined) this.over.add(nonce);
  }

  private current(blob: unknown): unknown {
    const nonce = nonceOf(blob);
    if (nonce !== undefined && this.over.has(nonce)) throw new VaultError('damaged', 'This part of the Vault was put back after it was changed or removed. It does not count.');
    return blob;
  }

  /** Also after a restart: the log says which entries were removed, and an id is never used again. */
  private currentEntry(id: string, blob: unknown): unknown {
    if (this.log.seen().removed.has(id)) throw new VaultError('damaged', 'This entry was put back after it was removed. It does not count.');
    return this.current(blob);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work);
    // Without its result: a new recovery code would stay in memory after `lock`.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private requireKey(): Buffer {
    if (this.key) return this.key;
    if (this.state() === 'none') throw noVault();
    throw new VaultError('locked', 'The Vault is locked.');
  }

  private open(key: Buffer, how: 'passphrase' | 'code'): void {
    if (this.key !== key) this.key?.fill(0);
    this.key = key;
    this.openedWith = how;
  }

  private assertNotLockedSince(locks: number): void {
    if (this.locks !== locks) throw new VaultError('locked', 'The Vault was locked in the meantime.');
  }

  private openUnlessLockedSince(locks: number, key: Buffer, how: 'passphrase' | 'code'): void {
    try {
      this.assertNotLockedSince(locks);
      // Before it opens: nothing is used while a row of the log cannot be written.
      this.log.writeWaiting(key);
    } catch (e) {
      key.fill(0);
      throw e;
    }
    this.open(key, how);
    try {
      this.settleRemoved();
    } catch (e) {
      this.lock();
      throw e;
    }
  }

  /** What was removed while the Vault was locked goes into the log, unless this run of oIDE has just written it there. */
  private settleRemoved(): void {
    const notes = this.d.db.prepare('SELECT id, data FROM vault_system WHERE id GLOB ?').all(`${REMOVED}*`) as Row[];
    if (!notes.length) return;
    this.change(() => {
      for (const { id: note, data } of notes) {
        const id = String(note).slice(REMOVED.length);
        const at = Number(Buffer.from(data as Uint8Array).toString('utf8'));
        const now = this.now();
        // Any program can write such a row, so the time may be nonsense.
        if (this.log.seen().system.get(id) !== undefined) this.log.appendAt(Number.isSafeInteger(at) && at > 0 && at < now ? at : now, { kind: 'system', action: 'removed', entry: { id } });
        this.d.db.prepare('DELETE FROM vault_system WHERE id = ?').run(String(note));
      }
    });
  }

  /** No header, and no rows of a Vault whose header is gone: a new key could never read those. */
  private checkNew(): void {
    if (this.d.db.prepare('SELECT 1 FROM vault_header').get()) throw new VaultError('exists', 'There is a Vault already.');
    for (const table of ['vault_entries', 'vault_grants', 'vault_requests', 'vault_system', 'vault_log']) {
      if (this.d.db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) {
        throw new VaultError('damaged', 'The Vault has lost its header. Restore it from a backup of the database.');
      }
    }
  }

  private header(): VaultHeader {
    const r = this.d.db.prepare('SELECT data FROM vault_header').get() as Row | undefined;
    if (!r) throw noVault();
    try {
      return VaultHeader.parse(JSON.parse(String(r.data)));
    } catch {
      throw new VaultError('damaged', 'The header of the Vault is damaged.');
    }
  }

  private saveHeader(header: VaultHeader): void {
    this.d.db.prepare('UPDATE vault_header SET data = ?').run(JSON.stringify(header));
  }

  private async keyByPassphrase(passphrase: string): Promise<Buffer> {
    const { cost, salt, wrappedKey } = this.header().passphrase;
    return this.unwrap('passphrase', await keyFromPassphrase(passphrase, Buffer.from(salt, 'base64'), cost), wrappedKey);
  }

  private keyByCode(code: string): Buffer {
    const { salt, wrappedKey } = this.header().recovery;
    const bare = readRecoveryCode(code);
    if (!bare) throw wrong('recovery');
    return this.unwrap('recovery', keyFromCode(bare, Buffer.from(salt, 'base64')), wrappedKey);
  }

  /**
   * The vault key from one of its wrapped copies. While the Vault is open it must also be the key in memory: an agent
   * can write to the database, and could put a key wrapped with its own passphrase in the header to pass the check.
   */
  private unwrap(slot: 'passphrase' | 'recovery', slotKey: Buffer, wrapped: string): Buffer {
    let key: Buffer;
    try {
      key = unseal(slotKey, { table: 'vault_header', id: slot }, Buffer.from(wrapped, 'base64'));
    } catch {
      throw wrong(slot);
    } finally {
      slotKey.fill(0);
    }
    if (key.length !== KEY_BYTES || (this.key && !timingSafeEqual(key, this.key))) {
      key.fill(0);
      throw wrong(slot);
    }
    return key;
  }
}

const noVault = () => new VaultError('none', 'There is no Vault yet.');
const notFound = () => new VaultError('not_found', 'There is no such entry in the Vault.');
const wrong = (slot: 'passphrase' | 'recovery') =>
  slot === 'passphrase' ? new VaultError('wrong_passphrase', 'That is not the passphrase.') : new VaultError('wrong_code', 'That is not the recovery code.');

/** How strong it is, is for the caller to say; an empty one is never meant. */
function checkPassphraseText(passphrase: string): void {
  if (!passphrase.trim()) throw new VaultError('invalid', 'The passphrase is empty.');
}

/** Names the fields that do not fit, never what they hold. */
function parseEntry(input: z.input<typeof VaultEntryContent> | Record<string, unknown>): VaultEntryContent {
  const r = VaultEntryContent.safeParse(input);
  if (r.success) return r.data;
  const fields = [...new Set(r.error.issues.map((i) => i.path.join('.') || 'entry'))].join(', ');
  throw new VaultError('invalid', `The entry cannot be saved. Check: ${fields}.`);
}

function sealJson(key: Uint8Array, place: BlobPlace, stored: unknown): Buffer {
  const plain = Buffer.from(JSON.stringify(stored), 'utf8');
  try {
    return seal(key, place, plain);
  } finally {
    plain.fill(0);
  }
}

function unsealEntry(key: Uint8Array, id: string, blob: unknown): VaultEntry {
  const { createdAt, updatedAt, entry } = unsealJson(key, { table: 'vault_entries', id }, blob, StoredVaultEntry);
  return { ...entry, id, createdAt, updatedAt };
}

function unsealJson<T extends z.ZodType>(key: Uint8Array, place: BlobPlace, blob: unknown, schema: T): z.output<T> {
  const plain = unseal(key, place, blob instanceof Uint8Array ? blob : new Uint8Array());
  try {
    return schema.parse(JSON.parse(plain.toString('utf8')));
  } catch {
    throw new VaultError('damaged', 'This part of the Vault cannot be read by this version of oIDE.');
  } finally {
    plain.fill(0);
  }
}
