import {
  holdsClaudeSignIn,
  type VaultAddEntryInput,
  type VaultEditEntryInput,
  type VaultEntryKind,
  type VaultEntryList,
  type VaultEntrySummary,
  type VaultLogEditPart,
  type VaultLogEntryRef,
  type VaultLogEvent,
  type VaultMakeSshKeyInput,
  type VaultReplaceValueInput,
  type VaultRevealInput,
  type VaultValue,
} from '@oide/protocol';
import { VaultError, vaultEntrySummary, type VaultEntry, type VaultEntryInput, type VaultStore } from '@oide/store';
import { IpcError, type InvokeMeta } from '../../ipc/router.js';
import type { VaultPerson } from './person.js';
import { readCommand, readHost } from './places.js';
import { generateSshKey, readSshPrivateKey } from './ssh/keys.js';
import type { VaultService } from './vault.js';

export interface VaultEntriesOptions {
  store: VaultStore;
  vault: Pick<VaultService, 'requireOn'>;
  person: Pick<VaultPerson, 'requirePerson'>;
  /** Tells every window and tab which entry to read again. */
  changed: (id: string) => void;
}

/**
 * The Vault's entries for the person (wiki vault.md › Entries), and the rules no screen can go around: where an entry may
 * be used, when the passphrase is needed, and what is refused. Every change and every look at a value is a row in the audit
 * log; one that cannot be logged does not happen.
 *
 * Only `reveal` gives a value. No error quotes what was typed, not even a host: a value may have been pasted there.
 */
export class VaultEntries {
  private readonly removedListeners: Array<(id: string) => void> = [];
  private readonly savedListeners: Array<(entry: VaultEntrySummary) => void> = [];

  constructor(private readonly o: VaultEntriesOptions) {}

  /** Runs `fn` after the person added or changed an entry. */
  onSaved(fn: (entry: VaultEntrySummary) => void): void {
    this.savedListeners.push(fn);
  }

  /** Runs `fn` after an entry was removed. */
  onRemoved(fn: (id: string) => void): void {
    this.removedListeners.push(fn);
  }

  list(): VaultEntryList {
    this.o.vault.requireOn();
    return this.o.store.listEntries();
  }

  read(id: string): VaultEntrySummary {
    this.o.vault.requireOn();
    return vaultEntrySummary(this.o.store.readEntry(id));
  }

  add({ name, note, hosts, commands, value }: VaultAddEntryInput): VaultEntrySummary {
    this.o.vault.requireOn();
    refuseClaudeSignIn(name, note, ...hosts, ...commands, ...Object.values(value));
    const places = readPlaces(value.kind, hosts, commands);
    const content = toStored(value);
    return this.save(
      () => this.o.store.addEntry({ ...content, name, note, ...places }),
      (entry) => ({ kind: 'person', action: 'add', entry }),
    );
  }

  /** The private half stays here, in the new entry. */
  makeSshKey({ name, note, hosts }: VaultMakeSshKeyInput): VaultEntrySummary {
    return this.add({ name, note, hosts, commands: [], value: { kind: 'ssh-key', privateKey: generateSshKey().privateKeyText } });
  }

  /** A host or command the entry did not have needs the passphrase: agents that have access get more. */
  async edit({ id, name, note, hosts, commands, passphrase }: VaultEditEntryInput, meta: InvokeMeta): Promise<VaultEntrySummary> {
    this.o.vault.requireOn();
    refuseClaudeSignIn(name ?? '', note ?? '', ...(hosts ?? []), ...(commands ?? []));
    if (passphrase !== undefined) await this.o.person.requirePerson(meta, 'always', passphrase);
    const old = this.read(id);
    const next = { name: name ?? old.name, note: note ?? old.note, ...readPlaces(old.kind, hosts ?? old.hosts, commands ?? old.commands) };
    const changed = changesOf(old, next);
    if (!changed.length) return old;
    if (passphrase === undefined && (changed.includes('hosts-added') || changed.includes('commands-added'))) {
      throw new IpcError("Adding a host or a command needs the Vault's passphrase: agents that may use this entry could then use it there too.", 'needs_passphrase');
    }
    return this.save(
      () => this.o.store.updateEntry(id, next),
      (entry) => ({ kind: 'person', action: 'edit', entry, changed }),
    );
  }

  /** The entry keeps its id, and with it who has access. */
  replaceValue({ id, value }: VaultReplaceValueInput): VaultEntrySummary {
    const { kind } = this.read(id);
    if (value.kind !== kind) throw new IpcError('The new value is of another kind than the entry. Add a new entry for it.', 'wrong_kind');
    refuseClaudeSignIn(...Object.values(value));
    const { secret } = toStored(value);
    return this.save(
      () => this.o.store.updateEntry(id, { secret }),
      (entry) => ({ kind: 'person', action: 'replace', entry }),
    );
  }

  /** A new Ed25519 key for the entry. The private half stays here, as with `makeSshKey`. */
  replaceSshKey(id: string): VaultEntrySummary {
    return this.replaceValue({ id, value: { kind: 'ssh-key', privateKey: generateSshKey().privateKeyText } });
  }

  /** All access to it ends: what lasts goes with the entry, the rest through `onRemoved`. The log keeps its rows. */
  remove(id: string): void {
    const name = this.nameOf(id);
    this.o.store.change(() => {
      this.o.store.removeEntry(id);
      this.o.store.log.append({ kind: 'person', action: 'remove', entry: { id, ...(name !== undefined ? { name } : {}) } });
    });
    for (const fn of this.removedListeners) fn(id);
    this.o.changed(id);
  }

  async reveal({ id, how, passphrase }: VaultRevealInput, meta: InvokeMeta): Promise<VaultValue> {
    await this.o.person.requirePerson(meta, 'always', passphrase);
    const entry = this.o.store.readEntry(id);
    this.o.store.log.append({ kind: 'person', action: how, entry: { id, name: entry.name } });
    return toValue(entry);
  }

  private save(write: () => VaultEntrySummary, row: (entry: VaultLogEntryRef) => VaultLogEvent): VaultEntrySummary {
    const saved = this.o.store.change(() => {
      const entry = write();
      this.o.store.log.append(row({ id: entry.id, name: entry.name }));
      return entry;
    });
    this.o.changed(saved.id);
    for (const fn of this.savedListeners) fn(saved);
    return saved;
  }

  /** Undefined for a damaged entry, which can still be removed. */
  private nameOf(id: string): string | undefined {
    try {
      return this.read(id).name;
    } catch (e) {
      if (e instanceof VaultError && e.code === 'damaged') return undefined;
      throw e;
    }
  }
}

/** Hosts and commands in the form they are saved in, each once, and only those the kind can be used with. */
function readPlaces(kind: VaultEntryKind, hosts: string[], commands: string[]): { hosts: string[]; commands: string[] } {
  if (kind === 'ssh-key' && commands.length) throw new IpcError('An SSH key is used at hosts, not in commands.', 'wrong_kind');
  if (kind === 'file' && hosts.length) throw new IpcError('A file is used in commands, not at hosts.', 'wrong_kind');
  if (!hosts.length && !commands.length) {
    const what = kind === 'ssh-key' ? 'one host' : kind === 'file' ? 'one command' : 'one host or command';
    throw new IpcError(`Name at least ${what} this entry may be used for.`, 'no_place');
  }
  return {
    hosts: readAll(hosts, (h) => readHost(h, kind), 'invalid_host', 'A host is a full name such as github.com, with a port if it is not the usual one: no wildcard, path or user name.'),
    commands: readAll(commands, readCommand, 'invalid_command', 'A command is a program and its first words, such as npm publish: no quotes, wildcards or shell signs.'),
  };
}

function readAll(texts: string[], read: (text: string) => string | undefined, code: string, message: string): string[] {
  const all = texts.map((text) => {
    const one = read(text);
    if (one === undefined) throw new IpcError(message, code);
    return one;
  });
  return [...new Set(all)];
}

type EntryText = Pick<VaultEntrySummary, 'name' | 'note' | 'hosts' | 'commands'>;

function changesOf(old: EntryText, next: EntryText): VaultLogEditPart[] {
  const extra = (a: string[], b: string[]) => a.some((x) => !b.includes(x));
  const parts: Record<VaultLogEditPart, boolean> = {
    name: next.name !== old.name,
    note: next.note !== old.note,
    'hosts-added': extra(next.hosts, old.hosts),
    'hosts-removed': extra(old.hosts, next.hosts),
    'commands-added': extra(next.commands, old.commands),
    'commands-removed': extra(old.commands, next.commands),
  };
  return (Object.keys(parts) as VaultLogEditPart[]).filter((p) => parts[p]);
}

type StoredContent<T = VaultEntryInput> = T extends VaultEntryInput ? Pick<T, 'kind' | 'secret'> : never;

/** Throws an `SshKeyError`, which says what is wrong with a pasted key. */
function toStored(value: VaultValue): StoredContent {
  switch (value.kind) {
    case 'token':
      return { kind: 'token', secret: { value: value.token } };
    case 'login':
      return { kind: 'login', secret: { username: value.username, password: value.password } };
    case 'ssh-key':
      return { kind: 'ssh-key', secret: { privateKey: value.privateKey, publicKey: readSshPrivateKey(value.privateKey).publicLine } };
    case 'file':
      return { kind: 'file', secret: { content: value.content } };
  }
}

function toValue(entry: VaultEntry): VaultValue {
  switch (entry.kind) {
    case 'token':
      return { kind: 'token', token: entry.secret.value };
    case 'login':
      return { kind: 'login', ...entry.secret };
    case 'ssh-key':
      return { kind: 'ssh-key', privateKey: entry.secret.privateKey };
    case 'file':
      return { kind: 'file', content: entry.secret.content };
  }
}

/** Hard rule 3 (CLAUDE.md): oIDE never stores a Claude sign-in, in no field. */
function refuseClaudeSignIn(...texts: string[]): void {
  if (texts.some(holdsClaudeSignIn)) {
    throw new IpcError('This is a Claude sign-in, which oIDE never stores: sign in with the Claude Code CLI itself. An API key from the Anthropic Console can go in.', 'claude_sign_in');
  }
}
