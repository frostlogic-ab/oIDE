import { holdsClaudeSignIn, VAULT_ENTRY_LIMITS, type VaultEntryKind, type VaultValue } from '@oide/protocol';
import type { Problem, VaultFieldName } from './form';

/** What the forms for an entry and for a new value hold while someone types, and what is wrong with it. */

export interface FormState {
  /** Something is typed that closing would lose. */
  dirty: boolean;
  /** Main is at work: the form stays until it has answered. */
  busy: boolean;
}

export type UsedAt = 'hosts' | 'commands';

/** What another kind needs stays while the person switches; only what shows is sent. */
export interface ValueDraft {
  token: string;
  username: string;
  password: string;
  key: 'new' | 'paste';
  privateKey: string;
  content: string;
}

export interface PlacesDraft {
  /** The list that shows, for a token and a login, which can have both. */
  usedAt: UsedAt;
  hosts: string[];
  hostText: string;
  commands: string[];
  commandText: string;
}

export interface WordsDraft {
  name: string;
  note: string;
}

export const NO_VALUE: ValueDraft = { token: '', username: '', password: '', key: 'new', privateKey: '', content: '' };
export const NO_PLACES: PlacesDraft = { usedAt: 'hosts', hosts: [], hostText: '', commands: [], commandText: '' };

export const hasValue = (d: ValueDraft) => [d.token, d.username, d.password, d.privateKey, d.content].some((t) => t.trim());

/** What `SshKeyError` says about a pasted key (main, services/vault/ssh/keys.ts). */
const KEY_ERRORS = new Set(['unsupported', 'damaged', 'has_passphrase', 'rsa_too_small', 'not_a_key', 'public_key']);
const CLAUDE_SIGN_IN = 'This is a Claude sign-in credential. The vault does not store those. Sign in under Settings › Claude Code instead.';

/** Which lists of places an entry of this kind has. */
export const placesOf = (kind: VaultEntryKind): UsedAt[] => (kind === 'ssh-key' ? ['hosts'] : kind === 'file' ? ['commands'] : ['hosts', 'commands']);
export const shownPlace = (kind: VaultEntryKind, d: PlacesDraft): UsedAt => {
  const all = placesOf(kind);
  return all.length === 1 ? all[0]! : d.usedAt;
};
/** With what is typed and no chip yet. */
export const listOf = (kind: VaultEntryKind, d: PlacesDraft, at: UsedAt): string[] => {
  if (!placesOf(kind).includes(at)) return [];
  const [list, text] = at === 'hosts' ? [d.hosts, d.hostText] : [d.commands, d.commandText];
  return [...new Set([...list, ...(text.trim() ? [text.trim()] : [])])];
};

/** The fields that hold the value, each with what to say when it is empty. */
function valueFields(kind: VaultEntryKind, d: ValueDraft): Array<[at: VaultFieldName, text: string, missing: string]> {
  switch (kind) {
    case 'token':
      return [['value', d.token, 'Paste the token.']];
    case 'login':
      return [
        ['username', d.username, 'Enter the user name.'],
        ['password', d.password, 'Enter the password.'],
      ];
    case 'ssh-key':
      return d.key === 'new' ? [] : [['value', d.privateKey, 'Paste the private key.']];
    case 'file':
      return [['value', d.content, 'Paste the text of the file.']];
  }
}

/** Undefined for a key that oIDE makes. */
export function valueOf(kind: VaultEntryKind, d: ValueDraft): VaultValue | undefined {
  switch (kind) {
    case 'token':
      return { kind, token: d.token };
    case 'login':
      return { kind, username: d.username, password: d.password };
    case 'ssh-key':
      return d.key === 'new' ? undefined : { kind, privateKey: d.privateKey };
    case 'file':
      return { kind, content: d.content };
  }
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/** What main would refuse for its size, or because it is missing, at its field. What a host or command looks like is for main. */
export function wordsProblem({ name, note }: WordsDraft): Problem | undefined {
  const most = VAULT_ENTRY_LIMITS;
  if (!name.trim()) return { at: 'name', text: 'Give it a name.' };
  if (name.trim().length > most.name) return { at: 'name', text: `Use at most ${most.name} characters.` };
  if (note.length > most.note) return { at: 'note', text: `Use at most ${most.note} characters. This note has ${note.length}.` };
  return undefined;
}

export function valueProblem(kind: VaultEntryKind, d: ValueDraft): Problem | undefined {
  const { valueBytes } = VAULT_ENTRY_LIMITS;
  for (const [at, text, missing] of valueFields(kind, d)) {
    if (!text.trim()) return { at, text: missing };
    if (bytesOf(text) > valueBytes) return { at, text: `At most ${valueBytes / 1024} KB. This is ${Math.ceil(bytesOf(text) / 1024)} KB.` };
  }
  return undefined;
}

export function placesProblem(kind: VaultEntryKind, d: PlacesDraft): Problem | undefined {
  const { place, places } = VAULT_ENTRY_LIMITS;
  for (const at of placesOf(kind)) {
    const list = listOf(kind, d, at);
    if (list.length > places) return { at, text: `At most ${places}. These are ${list.length}.` };
    if (list.some((p) => p.length > place)) return { at, text: `One of these is longer than ${place} characters.` };
  }
  if (!placesOf(kind).some((at) => listOf(kind, d, at).length)) return nowhere(kind, d);
  return undefined;
}

function nowhere(kind: VaultEntryKind, d: PlacesDraft): Problem {
  const at = shownPlace(kind, d);
  return { at, text: at === 'hosts' ? 'Add at least one address.' : 'Add at least one command.' };
}

/** Where main's error belongs, by its code. A draft that a form does not have is left out. */
export function problemFrom(code: string | undefined, text: string, kind: VaultEntryKind, d: { value?: ValueDraft; words?: WordsDraft; places?: PlacesDraft }): Problem | undefined {
  const { value, words, places } = d;
  if (code === 'claude_sign_in') {
    const texts: Array<[Problem['at'], string]> = [
      ...(value ? valueFields(kind, value).map(([at, t]): [Problem['at'], string] => [at, t]) : []),
      ...(words ? ([['name', words.name], ['note', words.note]] as Array<[Problem['at'], string]>) : []),
      ...(places ? placesOf(kind).flatMap((at) => listOf(kind, places, at).map((t): [Problem['at'], string] => [at, t])) : []),
    ];
    return { at: texts.find(([, t]) => holdsClaudeSignIn(t))?.[0] ?? 'form', text: CLAUDE_SIGN_IN };
  }
  if (code === 'no_place' && places) return nowhere(kind, places);
  if (code === 'invalid_host') return { at: 'hosts', text };
  if (code === 'invalid_command') return { at: 'commands', text };
  if (code && KEY_ERRORS.has(code) && kind === 'ssh-key' && value?.key === 'paste') return { at: 'value', text };
  return undefined;
}
