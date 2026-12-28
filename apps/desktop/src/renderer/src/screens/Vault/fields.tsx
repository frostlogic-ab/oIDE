import type { RefObject } from 'react';
import { VAULT_ENTRY_LIMITS, type VaultEntryKind } from '@oide/protocol';
import { ChipsField, SegmentedControl, TextArea, TextField } from '@oide/ui';
import { alertText } from './PassphraseField';
import { listOf, placesOf, shownPlace, type PlacesDraft, type UsedAt, type ValueDraft, type WordsDraft } from './draft';
import type { VaultForm } from './form';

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

interface PartProps<D> {
  draft: D;
  set: (part: Partial<D>) => void;
  form: VaultForm;
}

/** What a text field of a draft needs. */
function typed<D>({ draft, set, form }: PartProps<D>, key: { [K in keyof D]: D[K] extends string ? K : never }[keyof D]) {
  return {
    value: draft[key] as string,
    readOnly: form.busy,
    onChange: (e: { target: { value: string } }) => form.typing((value) => set({ [key]: value } as Partial<D>))(e.target.value),
  };
}

export function WordsFields({ nameRef, noteRef, ...p }: PartProps<WordsDraft> & { nameRef: RefObject<HTMLInputElement | null>; noteRef: RefObject<HTMLTextAreaElement | null> }) {
  return (
    <>
      <TextField ref={nameRef} label="Name" autoComplete="off" {...typed(p, 'name')} error={alertText(p.form.errorAt('name'))} />
      <TextArea ref={noteRef} label="Note for agents" className="text-[13px]!" rows={3} hint="Agents can read the name and this note, never the value." {...typed(p, 'note')} error={alertText(p.form.errorAt('note'))} />
    </>
  );
}

export interface ValueRefs {
  valueRef: RefObject<(HTMLInputElement & HTMLTextAreaElement) | null>;
  usernameRef: RefObject<HTMLInputElement | null>;
  passwordRef: RefObject<HTMLInputElement | null>;
}

/** The value of an entry. `oldGoes`: it replaces one, and this says what becomes of that. */
export function ValueFields({ kind, oldGoes, valueRef, usernameRef, passwordRef, ...p }: PartProps<ValueDraft> & ValueRefs & { kind: VaultEntryKind; oldGoes?: string }) {
  const { draft, set, form } = p;
  const error = alertText(form.errorAt('value'));
  const replaces = oldGoes !== undefined;
  /** "Name" in the form for a new entry, "New name" where it replaces one. */
  const label = (text: string) => (replaces ? `New ${text[0]!.toLowerCase()}${text.slice(1)}` : text);
  if (kind === 'token') return <TextField ref={valueRef} type="password" label={label('Value')} hint={oldGoes ?? 'Paste it here. It is hidden after you save it.'} {...VALUE_FIELD} {...typed(p, 'token')} error={error} />;
  if (kind === 'login') {
    return (
      <>
        <TextField ref={usernameRef} label={label('User name')} {...VALUE_FIELD} {...typed(p, 'username')} error={alertText(form.errorAt('username'))} />
        <TextField
          ref={passwordRef}
          type="password"
          label={label('Password')}
          hint={oldGoes ?? 'Both are hidden after you save them.'}
          {...VALUE_FIELD}
          {...typed(p, 'password')}
          error={alertText(form.errorAt('password'))}
        />
      </>
    );
  }
  if (kind === 'file') {
    return (
      <TextArea
        ref={valueRef}
        label={label('Text')}
        mono
        className="text-[11.5px]!"
        rows={8}
        hint={`Paste the text of the file, at most ${VAULT_ENTRY_LIMITS.valueBytes / 1024} KB. ${oldGoes ?? 'It is hidden after you save it.'}`}
        {...VALUE_FIELD}
        {...typed(p, 'content')}
        error={error}
      />
    );
  }
  return (
    <>
      <Choice
        label="Key"
        value={draft.key}
        onChange={(k) => form.typing<ValueDraft['key']>((key) => set({ key }))(k)}
        options={[
          { value: 'new', label: 'Generate a new key' },
          { value: 'paste', label: 'Paste a key' },
        ]}
      />
      {draft.key === 'new' ? (
        <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">
          oIDE makes the key when you {replaces ? 'choose Replace' : 'add the entry'}. You then copy its public half to the server. The private half stays in the vault.
        </p>
      ) : (
        <TextArea
          ref={valueRef}
          label={label('Private key')}
          mono
          className="text-[11.5px]!"
          rows={6}
          hint="The whole file, from “-----BEGIN” to “-----END”. It is hidden after you save it."
          {...VALUE_FIELD}
          {...typed(p, 'privateKey')}
          error={error}
        />
      )}
      {oldGoes && <p className="m-0 text-[12px] text-ink-3 leading-[1.45]">{oldGoes}</p>}
    </>
  );
}

/** Where an entry may be used. */
export function PlaceFields({ kind, draft, set, form, hostsRef, commandsRef }: PartProps<PlacesDraft> & { kind: VaultEntryKind; hostsRef: RefObject<HTMLInputElement | null>; commandsRef: RefObject<HTMLInputElement | null> }) {
  const place = shownPlace(kind, draft);
  /** The list that does not show is saved too, so its switch says how many it has. */
  const placeLabel = (at: UsedAt) => {
    const count = at === place ? 0 : listOf(kind, draft, at).length;
    return `${at === 'hosts' ? 'Web addresses' : 'Commands'}${count ? ` (${count})` : ''}`;
  };
  return (
    <>
      {placesOf(kind).length > 1 && (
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
          readOnly={form.busy}
          error={alertText(form.errorAt('hosts'))}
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
          readOnly={form.busy}
          error={alertText(form.errorAt('commands'))}
        />
      )}
    </>
  );
}

export function Choice<T extends string>({ label, ...rest }: { label: string; value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden="true" className="text-[12px] font-semibold text-ink-2">
        {label}
      </span>
      <SegmentedControl variant="inset" className="self-start" label={label} {...rest} />
    </div>
  );
}
