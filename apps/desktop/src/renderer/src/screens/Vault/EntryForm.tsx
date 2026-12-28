import { useEffect, useRef, useState } from 'react';
import type { VaultEntryKind, VaultEntrySummary } from '@oide/protocol';
import { Button } from '@oide/ui';
import { oide } from '../../lib/bridge';
import { asPerson } from '../../stores/vault';
import { FormProblem, KINDS } from './parts';
import { Choice, PlaceFields, ValueFields, WordsFields } from './fields';
import { hasValue, listOf, NO_PLACES, NO_VALUE, placesProblem, problemFrom, valueOf, valueProblem, wordsProblem, type FormState, type PlacesDraft, type ValueDraft, type WordsDraft } from './draft';
import { useVaultForm, type Problem } from './form';

/** Everything in the form. */
type Draft = { kind: VaultEntryKind } & WordsDraft & ValueDraft & PlacesDraft;

const EMPTY: Draft = { kind: 'token', name: '', note: '', ...NO_VALUE, ...NO_PLACES };
const isDirty = (d: Draft) => hasValue(d) || [d.name, d.note, d.hostText, d.commandText].some((t) => t.trim()) || d.hosts.length + d.commands.length > 0;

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
  const showing = (p: Problem | undefined): Problem | undefined => {
    const at = p?.at;
    if (at === 'hosts' || at === 'commands') setDraft((d) => ({ ...d, usedAt: at }));
    return p;
  };
  const form = useVaultForm({
    fields: { name: nameRef, note: noteRef, value: valueRef, username: usernameRef, password: passwordRef, hosts: hostsRef, commands: commandsRef, form: submitRef },
    check: () => showing(wordsProblem(draft) ?? valueProblem(kind, draft) ?? placesProblem(kind, draft)),
    problemFor: (code, text) => showing(problemFrom(code, text, kind, { value: draft, words: draft, places: draft })),
    send: async () => {
      const [name, note, value] = [draft.name.trim(), draft.note.trim(), valueOf(kind, draft)];
      const [hosts, commands] = [listOf(kind, draft, 'hosts'), listOf(kind, draft, 'commands')];
      const entry = await asPerson(() => (value ? oide.invoke('vault.addEntry', { name, note, hosts, commands, value }) : oide.invoke('vault.makeSshKey', { name, note, hosts })));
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
  const part = { draft, set, form };

  return (
    <form ref={formRef} onSubmit={form.submit} noValidate autoComplete="off" className="flex-1 min-h-0 flex flex-col">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4">
        <Choice label="Kind" value={kind} onChange={(k) => form.typing<VaultEntryKind>((v) => set({ kind: v }))(k)} options={(Object.keys(KINDS) as VaultEntryKind[]).map((value) => ({ value, label: KINDS[value].name }))} />
        <WordsFields {...part} nameRef={nameRef} noteRef={noteRef} />
        <ValueFields {...part} kind={kind} valueRef={valueRef} usernameRef={usernameRef} passwordRef={passwordRef} />
        <PlaceFields {...part} kind={kind} hostsRef={hostsRef} commandsRef={commandsRef} />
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
