import { useEffect, useRef, useState } from 'react';
import { holdsClaudeSignIn, VAULT_ENTRY_LIMITS, type VaultEntryKind, type VaultEntrySummary, type VaultValue } from '@oide/protocol';
import { Button, ChipsField, SegmentedControl, TextArea, TextField } from '@oide/ui';
import { oide } from '../../lib/bridge';
import { FormProblem, KINDS } from './parts';
import { alertText } from './PassphraseField';
import { useVaultForm, type Problem, type VaultFieldName } from './form';

export interface FormState {
  /** Something is typed that closing would lose. */
  dirty: boolean;
  /** Main is at work: the form stays until it has answered. */
  busy: boolean;
}

type UsedAt = 'hosts' | 'commands';

/** Everything in the form. What another kind needs stays while the person switches; only what shows is sent. */
interface Draft {
  kind: VaultEntryKind;
  name: string;
  note: string;
  token: string;
  username: string;
  password: string;
  key: 'new' | 'paste';
  privateKey: string;
  content: string;
  /** For a token and a login, which can have both. */
  usedAt: UsedAt;
  hosts: string[];
  hostText: string;
  commands: string[];
  commandText: string;
}

const EMPTY: Draft = { kind: 'token', name: '', note: '', token: '', username: '', password: '', key: 'new', privateKey: '', content: '', usedAt: 'hosts', hosts: [], hostText: '', commands: [], commandText: '' };
const isDirty = (d: Draft) => [d.name, d.note, d.token, d.username, d.password, d.privateKey, d.content, d.hostText, d.commandText].some((t) => t.trim()) || d.hosts.length + d.commands.length > 0;

/** For a field with a value: no password manager offers to save or fill it, and no spell checker reads it. */
const VALUE_FIELD = {
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'none',
  spellCheck: false,
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

/** What `SshKeyError` says about a pasted key (main, services/vault/ssh/keys.ts). */
const KEY_ERRORS = new Set(['unsupported', 'damaged', 'has_passphrase', 'rsa_too_small', 'not_a_key', 'public_key']);
const CLAUDE_SIGN_IN = 'This is a Claude sign-in credential. The vault does not store those. Sign in under Settings › Claude Code instead.';

/** Which lists of places this draft sends. */
const placesOf = ({ kind }: Draft): UsedAt[] => (kind === 'ssh-key' ? ['hosts'] : kind === 'file' ? ['commands'] : ['hosts', 'commands']);
const shownPlace = (d: Draft): UsedAt => {
  const all = placesOf(d);
  return all.length === 1 ? all[0]! : d.usedAt;
};
/** With what is typed and no chip yet. */
const listOf = (d: Draft, at: UsedAt): string[] => {
  if (!placesOf(d).includes(at)) return [];
  const [list, text] = at === 'hosts' ? [d.hosts, d.hostText] : [d.commands, d.commandText];
  return [...new Set([...list, ...(text.trim() ? [text.trim()] : [])])];
};

/** The fields that hold the value, each with what to say when it is empty. */
function valueFields(d: Draft): Array<[at: VaultFieldName, text: string, missing: string]> {
  switch (d.kind) {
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
function valueOf(d: Draft): VaultValue | undefined {
  switch (d.kind) {
    case 'token':
      return { kind: 'token', token: d.token };
    case 'login':
      return { kind: 'login', username: d.username, password: d.password };
    case 'ssh-key':
      return d.key === 'new' ? undefined : { kind: 'ssh-key', privateKey: d.privateKey };
    case 'file':
      return { kind: 'file', content: d.content };
  }
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/** What main would refuse for its size, or because it is missing, at its field. What a host or command looks like is for main. */
function problemIn(d: Draft): Problem | undefined {
  const { name, note, place, places, valueBytes } = VAULT_ENTRY_LIMITS;
  if (!d.name.trim()) return { at: 'name', text: 'Give it a name.' };
  if (d.name.trim().length > name) return { at: 'name', text: `Use at most ${name} characters.` };
  if (d.note.length > note) return { at: 'note', text: `Use at most ${note} characters. This note has ${d.note.length}.` };
  for (const [at, text, missing] of valueFields(d)) {
    if (!text.trim()) return { at, text: missing };
    if (bytesOf(text) > valueBytes) return { at, text: `At most ${valueBytes / 1024} KB. This is ${Math.ceil(bytesOf(text) / 1024)} KB.` };
  }
  for (const at of placesOf(d)) {
    const list = listOf(d, at);
    if (list.length > places) return { at, text: `At most ${places}. These are ${list.length}.` };
    if (list.some((p) => p.length > place)) return { at, text: `One of these is longer than ${place} characters.` };
  }
  if (!placesOf(d).some((at) => listOf(d, at).length)) return nowhere(d);
  return undefined;
}

function nowhere(d: Draft): Problem {
  const at = shownPlace(d);
  return { at, text: at === 'hosts' ? 'Add at least one address.' : 'Add at least one command.' };
}

/**
 * The form for a new entry of any kind. What is typed is in this component alone and goes with it: no store, route or toast
 * has a value, and the fields are emptied once main has saved it.
 */
export function EntryForm({ onState, onCancel, onAdded }: { onState: (state: FormState) => void; onCancel: () => void; onAdded: (entry: VaultEntrySummary, made: boolean) => void }) {
  const [draft, setDraft] = useState(EMPTY);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const valueRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const hostsRef = useRef<HTMLInputElement>(null);
  const commandsRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const { kind } = draft;

  /** The list with the problem may be the one that does not show. */
  const showing = (p: Problem): Problem => {
    const at = p.at;
    if (at === 'hosts' || at === 'commands') setDraft((d) => ({ ...d, usedAt: at }));
    return p;
  };
  const form = useVaultForm({
    fields: { name: nameRef, note: noteRef, value: valueRef, username: usernameRef, password: passwordRef, hosts: hostsRef, commands: commandsRef, form: submitRef },
    check: () => {
      const wrong = problemIn(draft);
      return wrong && showing(wrong);
    },
    problemFor: (code, text) => {
      if (code === 'claude_sign_in') {
        const texts: Array<[Problem['at'], string]> = [...valueFields(draft).map(([at, t]): [Problem['at'], string] => [at, t]), ['name', draft.name], ['note', draft.note], ...placesOf(draft).flatMap((at) => listOf(draft, at).map((t): [Problem['at'], string] => [at, t]))];
        return showing({ at: texts.find(([, t]) => holdsClaudeSignIn(t))?.[0] ?? 'form', text: CLAUDE_SIGN_IN });
      }
      if (code === 'no_place') return nowhere(draft);
      if (code === 'invalid_host') return showing({ at: 'hosts', text });
      if (code === 'invalid_command') return showing({ at: 'commands', text });
      if (code && KEY_ERRORS.has(code) && kind === 'ssh-key' && draft.key === 'paste') return { at: 'value', text };
      return undefined;
    },
    send: async () => {
      const [name, note, value] = [draft.name.trim(), draft.note.trim(), valueOf(draft)];
      const [hosts, commands] = [listOf(draft, 'hosts'), listOf(draft, 'commands')];
      const entry = value ? await oide.invoke('vault.addEntry', { name, note, hosts, commands, value }) : await oide.invoke('vault.makeSshKey', { name, note, hosts });
      setDraft(EMPTY);
      onAdded(entry, !value);
    },
  });

  const { busy } = form;
  const dirty = isDirty(draft);
  useEffect(() => onState({ dirty, busy }), [onState, dirty, busy]);
  useEffect(() => () => onState({ dirty: false, busy: false }), [onState]);
  // The form opens beside what has the focus: its first control takes it. On a phone the sheet has it already.
  useEffect(() => {
    if (!formRef.current?.closest('[aria-modal="true"]')) formRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  }, []);

  const set = (part: Partial<Draft>) => {
    if (!busy) setDraft((d) => ({ ...d, ...part }));
  };
  const typed = (key: 'name' | 'note' | 'token' | 'username' | 'password' | 'privateKey' | 'content') => ({
    value: draft[key],
    readOnly: busy,
    onChange: (e: { target: { value: string } }) => form.typing((value) => set({ [key]: value }))(e.target.value),
  });
  const error = (at: Problem['at']) => alertText(form.errorAt(at));
  const place = shownPlace(draft);
  const other = place === 'hosts' ? 'commands' : 'hosts';

  /** The list that does not show is saved too, so its switch says how many it has. */
  const placeLabel = (at: UsedAt) => {
    const count = at === other ? listOf(draft, at).length : 0;
    return `${at === 'hosts' ? 'Web addresses' : 'Commands'}${count ? ` (${count})` : ''}`;
  };

  return (
    <form ref={formRef} onSubmit={form.submit} noValidate autoComplete="off" className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4">
        <Choice label="Kind" value={kind} onChange={(k) => form.typing<VaultEntryKind>((v) => set({ kind: v }))(k)} options={(Object.keys(KINDS) as VaultEntryKind[]).map((value) => ({ value, label: KINDS[value].name }))} />
        <TextField ref={nameRef} label="Name" autoComplete="off" {...typed('name')} error={error('name')} />
        <TextArea ref={noteRef} label="Note for agents" className="text-[13px]!" rows={3} hint="Agents can read the name and this note, never the value." {...typed('note')} error={error('note')} />

        {kind === 'token' && <TextField ref={valueRef} type="password" label="Value" hint="Paste it here. It is hidden after you save it." {...VALUE_FIELD} {...typed('token')} error={error('value')} />}
        {kind === 'login' && (
          <>
            <TextField ref={usernameRef} label="User name" {...VALUE_FIELD} {...typed('username')} error={error('username')} />
            <TextField ref={passwordRef} type="password" label="Password" hint="Both are hidden after you save them." {...VALUE_FIELD} {...typed('password')} error={error('password')} />
          </>
        )}
        {kind === 'ssh-key' && (
          <>
            <Choice
              label="Key"
              value={draft.key}
              onChange={(k) => form.typing<Draft['key']>((key) => set({ key }))(k)}
              options={[
                { value: 'new', label: 'Generate a new key' },
                { value: 'paste', label: 'Paste a key' },
              ]}
            />
            {draft.key === 'new' ? (
              <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">oIDE makes the key when you add the entry. You then copy its public half to the server. The private half stays in the vault.</p>
            ) : (
              <TextArea ref={valueRef} label="Private key" mono className="text-[11.5px]!" rows={6} hint="The whole file, from “-----BEGIN” to “-----END”. It is hidden after you save it." {...VALUE_FIELD} {...typed('privateKey')} error={error('value')} />
            )}
          </>
        )}
        {kind === 'file' && (
          <TextArea
            ref={valueRef}
            label="Text"
            mono
            className="text-[11.5px]!"
            rows={8}
            hint={`Paste the text of the file, at most ${VAULT_ENTRY_LIMITS.valueBytes / 1024} KB. It is hidden after you save it.`}
            {...VALUE_FIELD}
            {...typed('content')}
            error={error('value')}
          />
        )}

        {placesOf(draft).length > 1 && (
          <Choice
            label="Can be used for"
            value={draft.usedAt}
            onChange={(usedAt) => set({ usedAt })}
            options={[
              { value: 'hosts', label: placeLabel('hosts') },
              { value: 'commands', label: placeLabel('commands') },
            ]}
          />
        )}
        {place === 'hosts' ? (
          <ChipsField
            ref={hostsRef}
            mono
            label="Only these addresses"
            placeholder="Add an address"
            separator={/[\s,;]+/}
            hint={kind === 'ssh-key' ? undefined : 'Anything else asks you again, even with access.'}
            value={draft.hosts}
            onChange={form.typing<string[]>((hosts) => set({ hosts }))}
            text={draft.hostText}
            onTextChange={form.typing((hostText) => set({ hostText }))}
            readOnly={busy}
            error={error('hosts')}
          />
        ) : (
          <ChipsField
            ref={commandsRef}
            mono
            label="Only these commands"
            placeholder="Add a command"
            hint="Such as npm publish, with anything after it. Anything else asks you again, even with access."
            value={draft.commands}
            onChange={form.typing<string[]>((commands) => set({ commands }))}
            text={draft.commandText}
            onTextChange={form.typing((commandText) => set({ commandText }))}
            readOnly={busy}
            error={error('commands')}
          />
        )}
        <FormProblem text={form.errorAt('form')} />
      </div>
      <div className="shrink-0 flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-line">
        <Button size={32} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button ref={submitRef} size={32} variant="primary" type="submit" loading={busy}>
          Add entry
        </Button>
      </div>
    </form>
  );
}

function Choice<T extends string>({ label, ...rest }: { label: string; value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden="true" className="text-[12px] font-semibold text-ink-2">
        {label}
      </span>
      <SegmentedControl variant="inset" className="self-start" label={label} {...rest} />
    </div>
  );
}
