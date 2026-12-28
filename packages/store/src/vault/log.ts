import { createHmac, hkdfSync } from 'node:crypto';
import { VaultLogEvent, VaultLogQuery, type VaultSystemKind, type VaultLogPage, type VaultLogProblem, type VaultLogQueryInput, type VaultLogRow } from '@oide/protocol';
import { z } from 'zod';
import type { Database } from '../db.js';
import type { Row } from '../util.js';
import { KEY_BYTES, seal, unseal } from './crypto.js';
import { VaultError } from './errors.js';

/** What a row's blob holds, as JSON. `prev`: the keyed hash over the row before it. The event is parsed when it is shown. */
const StoredRow = z.object({ prev: z.string(), at: z.number(), event: z.unknown() });
type StoredRow = z.infer<typeof StoredRow>;

/** The number, hash and time of the newest row. */
const Head = z.object({ seq: z.number().int().nonnegative(), hash: z.string(), at: z.number() });
type Head = z.infer<typeof Head>;

/** The head sits in the log's own table under a number no row has. */
const HEAD_SEQ = 0;
const MAX_SEQ = Number.MAX_SAFE_INTEGER;
/** `prev` of the first row written after the head was lost. No hash is empty, so the check reports that place for good. */
const NO_HASH = '';

/** When an entry was used, and by which agent, with the name it had then. */
export interface VaultUse {
  at: number;
  agent?: { id: string; name: string };
}

/** From all rows: the newest use of each entry, and the name each agent and project had last, by its id, the newest last. */
export interface VaultLogSeen {
  uses: Map<string, VaultUse>;
  agents: Map<string, string>;
  projects: Map<string, string>;
  /** When each access was last used, by its id. */
  byAccess: Map<string, number>;
  /** Access that ended for good, by its id: revoked, or replaced by newer access of the same holder. */
  ended: Set<string>;
  /** Entries that were removed. Their ids are never used again. */
  removed: Set<string>;
  /** What each system entry holds now (its `rev`), by its id; undefined once it was removed. */
  system: Map<string, string | undefined>;
  /** The newest use of each system entry, by its id. */
  systemUses: Map<string, VaultUse>;
  /** The kinds of system entries the person moved into the Vault. */
  moved: Set<VaultSystemKind>;
}

interface Keys {
  /** The vault key itself; never overwritten here. */
  vault: Buffer;
  chain: Buffer;
}

/** What the log needs of the Vault: its key, and an error (`none` or `locked`) when there is none. */
export interface VaultLogKey {
  current(): Buffer | undefined;
  /** Throws `none` when there is no Vault, `locked` when it is locked. */
  require(): Buffer;
}

/**
 * The Vault's audit log (ADR 0068, wiki vault.md). Each row is encrypted with the vault key and carries a keyed hash over
 * the row before it, so a changed, missing or moved row shows. The newest row's number and hash are kept encrypted too,
 * so a cut-off end shows as well. Nothing here deletes or changes a row.
 *
 * `append` while the Vault is locked keeps the row in memory with its own time; the next unlock writes it. **Those rows
 * are lost if oIDE stops before that unlock**: without the key they cannot be encrypted, and they are not put on disk
 * readable.
 *
 * It cannot show an older copy of the whole log put back, nor what a deleted log held.
 */
export class VaultLog {
  private waiting: Array<{ at: number; event: VaultLogEvent }> = [];
  /** What `seen` read up to row `seq`. */
  private known: (VaultLogSeen & { seq: number; /** The newest lasting access of each entry and holder. */ newest: Map<string, string> }) | undefined;
  /** Runs after rows were added; the transaction they are in may still be open. */
  onAdded: (() => void) | undefined;

  constructor(
    private readonly d: Database,
    private readonly key: VaultLogKey,
    private readonly now: () => number,
  ) {}

  /**
   * Adds a row with the time of now. In a transaction of the caller, the row and the change it is about are written
   * together or not at all. Throws `invalid` for a field the row does not have, naming no content.
   */
  append(input: VaultLogEvent): void {
    const event = parseEvent(input);
    const row = { at: this.now(), event };
    const vault = this.key.current();
    if (vault) return this.write(vault, [row]);
    try {
      this.key.require();
    } catch (e) {
      if (!(e instanceof VaultError && e.code === 'locked')) throw e;
      this.waiting.push(row);
    }
  }

  /** Of something that happened earlier, while the Vault was locked. Needs it open. */
  appendAt(at: number, input: VaultLogEvent): void {
    this.write(this.key.require(), [{ at, event: parseEvent(input) }]);
  }

  /** Newest first. Every row is encrypted, so a filter reads rows until the page is full. */
  list(query: VaultLogQueryInput = {}): VaultLogPage {
    const vault = this.key.require();
    const q = VaultLogQuery.safeParse(query);
    if (!q.success) throw new VaultError('invalid', 'That is not a question for the log.');
    const { entryId, agentId, projectId, before, limit } = q.data;
    const rows: VaultLogRow[] = [];
    let unreadable = 0;
    const found = this.d.db.prepare('SELECT seq, data FROM vault_log WHERE seq > ? AND seq < ? ORDER BY seq DESC').iterate(HEAD_SEQ, before ?? MAX_SEQ);
    for (const r of found as Iterable<Row>) {
      const seq = Number(r.seq);
      const stored = openRow(vault, seq, r.data);
      const event = stored && VaultLogEvent.safeParse(stored.event);
      if (!event?.success) {
        unreadable++;
        continue;
      }
      const e = event.data;
      if (entryId !== undefined && !('entry' in e && e.entry?.id === entryId)) continue;
      if (agentId !== undefined && !(e.kind === 'access' && e.agent?.id === agentId)) continue;
      if (projectId !== undefined && !(e.kind === 'access' && e.project?.id === projectId)) continue;
      if (rows.length === limit) return { rows, next: rows[limit - 1]!.seq, unreadable };
      rows.push({ seq, at: stored!.at, event: e });
    }
    return { rows, unreadable };
  }

  /** The newest use of each entry, by its id. */
  lastUses(): ReadonlyMap<string, VaultUse> {
    return this.seen().uses;
  }

  /** Reads the whole log once after an unlock, then only the rows added since. */
  seen(): Readonly<VaultLogSeen> {
    const vault = this.key.require();
    const known = (this.known ??= { seq: HEAD_SEQ, uses: new Map(), agents: new Map(), projects: new Map(), byAccess: new Map(), ended: new Set(), removed: new Set(), system: new Map(), systemUses: new Map(), moved: new Set(), newest: new Map() });
    const added = this.d.db.prepare('SELECT seq, data FROM vault_log WHERE seq > ? AND seq < ? ORDER BY seq').iterate(known.seq, MAX_SEQ);
    for (const r of added as Iterable<Row>) {
      known.seq = Number(r.seq);
      const stored = openRow(vault, known.seq, r.data);
      const event = stored && VaultLogEvent.safeParse(stored.event).data;
      if (event?.kind === 'person' && event.action === 'remove') known.removed.add(event.entry.id);
      if (event?.kind === 'system') {
        if (event.action === 'moved') known.moved.add(event.what);
        else if (event.action === 'used') known.systemUses.set(event.entry.id, { at: stored!.at, ...(event.agent ? { agent: event.agent } : {}) });
        else known.system.set(event.entry.id, event.action === 'removed' ? undefined : event.rev);
      }
      if (event?.kind !== 'access') continue;
      if (event.access && event.decision === 'revoked') known.ended.add(event.access.id);
      if (event.access && event.entry && event.decision === 'always' && event.decidedBy === 'person') {
        const { id, to } = event.access;
        const holder = JSON.stringify([event.entry.id, to.kind, to.id]);
        const before = known.newest.get(holder);
        if (before !== undefined && before !== id) known.ended.add(before);
        known.newest.set(holder, id);
      }
      if (event.agent) setLast(known.agents, event.agent);
      if (event.project) setLast(known.projects, event.project);
      if (event.result && event.entry) known.uses.set(event.entry.id, { at: stored!.at, ...(event.agent ? { agent: event.agent } : {}) });
      if (event.result && event.access) known.byAccess.set(event.access.id, stored!.at);
    }
    return known;
  }

  /** When each access was last used, by its id. */
  lastUsesByAccess(): ReadonlyMap<string, number> {
    return this.seen().byAccess;
  }

  /** For `VaultStore.lock`: what was read of the log is not kept while it is locked. */
  forget(): void {
    this.known = undefined;
  }

  /** For `VaultStore.removeAll`: rows that wait for an unlock belong to a Vault that is gone, and must not go in the next one. */
  drop(): void {
    this.forget();
    this.waiting = [];
  }

  /** Every place where the log is not as it was written, oldest first; empty when nothing is wrong. */
  check(): VaultLogProblem[] {
    return this.withKeys(this.key.require(), (keys) => {
      const problems: VaultLogProblem[] = [];
      let good: { seq: number; hash: string; at?: number } = { seq: HEAD_SEQ, hash: startHash(keys) };
      let last = HEAD_SEQ;
      const all = this.d.db.prepare('SELECT seq, data FROM vault_log WHERE seq > ? AND seq < ? ORDER BY seq').iterate(HEAD_SEQ, MAX_SEQ);
      for (const r of all as Iterable<Row>) {
        const seq = (last = Number(r.seq));
        const row = openRow(keys.vault, seq, r.data);
        if (!row) continue;
        // A row that does not open leaves a gap in the numbers too, so this finds it at the next good row.
        if (seq !== good.seq + 1 || row.prev !== good.hash) problems.push(span(good.at, row.at));
        good = { seq, hash: hashOf(keys, seq, r.data), at: row.at };
      }

      const head = this.readHead(keys.vault);
      const strange = this.d.db.prepare('SELECT 1 FROM vault_log WHERE seq < ? OR seq >= ?').get(HEAD_SEQ, MAX_SEQ);
      if (head && head.seq > good.seq) problems.push(span(good.at, head.at));
      else if (!head) problems.push(span(good.at));
      // An older head put back, or something added after the end.
      else if (head.seq < good.seq || head.hash !== good.hash) problems.push(span(Math.min(head.at, good.at ?? head.at)));
      else if (last > good.seq || strange) problems.push(span(good.at));
      return problems;
    });
  }

  /** For `VaultStore.create`: the head of an empty log. */
  start(vault: Buffer): void {
    this.withKeys(vault, (keys) => this.writeHead(keys, { seq: HEAD_SEQ, hash: startHash(keys), at: this.now() }));
  }

  /** For `VaultStore`, before it opens: writes what happened while it was locked. The rows stay in memory if that fails. */
  writeWaiting(vault: Buffer): void {
    if (!this.waiting.length) return;
    this.write(vault, this.waiting);
    this.waiting = [];
  }

  private write(vault: Buffer, rows: ReadonlyArray<{ at: number; event: VaultLogEvent }>): void {
    this.withKeys(vault, (keys) =>
      this.d.transaction(() => {
        let head = this.readHead(vault) ?? this.lostHead(vault);
        for (const { at, event } of rows) {
          const seq = this.freeAfter(head.seq);
          const blob = sealJson(vault, String(seq), { prev: head.hash, at, event } satisfies StoredRow);
          this.d.db.prepare('INSERT INTO vault_log (seq, data) VALUES (?, ?)').run(seq, blob);
          head = { seq, hash: hashOf(keys, seq, blob), at };
        }
        this.writeHead(keys, head);
      }),
    );
    this.onAdded?.();
  }

  /**
   * The next number. Normally the one after the head. When an older head was put back, or a row added past the end, those
   * rows are left alone and the new one goes after them, where its hash shows the break.
   */
  private freeAfter(seq: number): number {
    const taken = this.d.db.prepare('SELECT 1 FROM vault_log WHERE seq = ?');
    let next = seq + 1;
    while (taken.get(next)) next++;
    return next;
  }

  /** The head is gone or damaged: logging goes on after the newest good row, with a break the check always reports. */
  private lostHead(vault: Buffer): Head {
    const rows = this.d.db.prepare('SELECT seq, data FROM vault_log WHERE seq > ? AND seq < ? ORDER BY seq DESC').iterate(HEAD_SEQ, MAX_SEQ);
    for (const r of rows as Iterable<Row>) {
      const row = openRow(vault, Number(r.seq), r.data);
      if (row) return { seq: Number(r.seq), hash: NO_HASH, at: row.at };
    }
    return { seq: HEAD_SEQ, hash: NO_HASH, at: this.now() };
  }

  private readHead(vault: Buffer): Head | undefined {
    const r = this.d.db.prepare('SELECT data FROM vault_log WHERE seq = ?').get(HEAD_SEQ) as Row | undefined;
    return r && openJson(vault, 'head', r.data, Head);
  }

  private writeHead(keys: Keys, head: Head): void {
    this.d.db.prepare('INSERT OR REPLACE INTO vault_log (seq, data) VALUES (?, ?)').run(HEAD_SEQ, sealJson(keys.vault, 'head', head));
  }

  private withKeys<T>(vault: Buffer, fn: (keys: Keys) => T): T {
    const chain = Buffer.from(hkdfSync('sha256', vault, new Uint8Array(), 'oide-vault log chain', KEY_BYTES));
    try {
      return fn({ vault, chain });
    } finally {
      chain.fill(0);
    }
  }
}

/** A Map keeps the order in which keys were first set, so one seen again is taken out first. */
function setLast(names: Map<string, string>, { id, name }: { id: string; name: string }): void {
  names.delete(id);
  names.set(id, name);
}

const span = (from?: number, to?: number): VaultLogProblem => ({ ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) });

/** `prev` of the first row. */
const startHash = (keys: Keys): string => createHmac('sha256', keys.chain).update('start').digest('base64');

/** Over the row as it is stored. The row holds the hash before it, so each hash covers all rows up to there. */
const hashOf = (keys: Keys, seq: number, blob: unknown): string =>
  createHmac('sha256', keys.chain)
    .update(`${seq}:`)
    .update(blob as Uint8Array)
    .digest('base64');

const openRow = (vault: Buffer, seq: number, blob: unknown): StoredRow | undefined => openJson(vault, String(seq), blob, StoredRow);

function sealJson(vault: Buffer, id: string, value: unknown): Buffer {
  const plain = Buffer.from(JSON.stringify(value), 'utf8');
  try {
    return seal(vault, { table: 'vault_log', id }, plain);
  } finally {
    plain.fill(0);
  }
}

/** Undefined for a blob that was changed, moved or not written with this key. */
function openJson<T>(vault: Buffer, id: string, blob: unknown, schema: z.ZodType<T>): T | undefined {
  if (!(blob instanceof Uint8Array)) return undefined;
  let plain: Buffer | undefined;
  try {
    plain = unseal(vault, { table: 'vault_log', id }, blob);
    return schema.parse(JSON.parse(plain.toString('utf8')));
  } catch {
    return undefined;
  } finally {
    plain?.fill(0);
  }
}

function parseEvent(input: VaultLogEvent): VaultLogEvent {
  const r = VaultLogEvent.safeParse(input);
  // Not which field: for one the row does not have, zod would name it, and the name came from outside.
  if (!r.success) throw new VaultError('invalid', 'The log has no such row.');
  return r.data;
}
