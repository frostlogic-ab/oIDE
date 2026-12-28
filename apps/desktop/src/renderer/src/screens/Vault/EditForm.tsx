import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { VaultAccessInfo, VaultEditEntryInput, VaultEntrySummary } from '@oide/protocol';
import { Button, Icon, isPhone } from '@oide/ui';
import { oide } from '../../lib/bridge';
import { listOf, NO_PLACES, placesOf, placesProblem, problemFrom, wordsProblem, type FormState, type PlacesDraft, type UsedAt, type WordsDraft } from './draft';
import { PlaceFields, WordsFields } from './fields';
import { noPassphrase, useVaultForm, type Problem } from './form';
import { FormProblem, KINDS } from './parts';
import { PassphraseField } from './PassphraseField';
import { whoHas } from './useEntries';

type Draft = WordsDraft & PlacesDraft;

/** What `list` has and `old` does not. Main saves a host in lower case, so another case is no other host. */
function addedTo(old: readonly string[], list: readonly string[], at: UsedAt): string[] {
  const key = (p: string) => (at === 'hosts' ? p.toLowerCase() : p);
  const there = new Set(old.map(key));
  return list.filter((p) => !there.has(key(p)));
}
/**
 * The draft after the entry was changed in another window, from `was` to `now`. What the person did not touch follows it;
 * their own text stays, and what they added to a list or took out of it is done to the new one.
 */
function follow(d: Draft, was: VaultEntrySummary, now: VaultEntrySummary): Draft {
  const text = (at: 'name' | 'note') => (d[at] === was[at] ? now[at] : d[at]);
  const list = (at: UsedAt) => {
    const kept = now[at].filter((p) => d[at].includes(p) || !was[at].includes(p));
    const own = addedTo(was[at], d[at], at);
    return [...kept, ...addedTo(now[at], own, at)];
  };
  return { ...d, name: text('name'), note: text('note'), hosts: list('hosts'), commands: list('commands') };
}
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((p) => b.includes(p));

/**
 * The form for an entry's name, note and places; its value has a dialog of its own. A new host or command gives agents that
 * have access more, so it says who and takes the passphrase, which main checks (`needs_passphrase`).
 */
export function EditForm({ entry, access, onState, onCancel, onSaved }: { entry: VaultEntrySummary; access: readonly VaultAccessInfo[]; onState: (state: FormState) => void; onCancel: () => void; onSaved: (entry: VaultEntrySummary) => void }) {
  const [draft, setDraft] = useState<Draft>(() => ({ ...NO_PLACES, name: entry.name, note: entry.note, hosts: entry.hosts, commands: entry.commands, usedAt: entry.hosts.length ? 'hosts' : 'commands' }));
  /** The entry the draft belongs to: `entry` is read again while the form is open. */
  const [base, setBase] = useState(entry);
  if (base !== entry) {
    setBase(entry);
    setDraft((d) => follow(d, base, entry));
  }
  const [passphrase, setPassphrase] = useState('');
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const hostsRef = useRef<HTMLInputElement>(null);
  const commandsRef = useRef<HTMLInputElement>(null);
  const passphraseRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const { kind } = entry;

  /** What is typed and no chip yet does not count here, or each letter would be a new address. Saving makes it one. */
  const added = { hosts: addedTo(entry.hosts, draft.hosts, 'hosts'), commands: addedTo(entry.commands, draft.commands, 'commands') };
  const more = [...added.hosts, ...added.commands];

  /** Only what the person changed: the draft has followed the entry (`follow`), so the rest is the same. */
  const changes = (): Omit<VaultEditEntryInput, 'id' | 'passphrase'> => {
    const [name, note] = [draft.name.trim(), draft.note.trim()];
    const lists = placesOf(kind).map((at) => [at, listOf(kind, draft, at)] as const).filter(([at, list]) => !sameList(list, entry[at]));
    return { ...(name !== entry.name ? { name } : {}), ...(note !== entry.note.trim() ? { note } : {}), ...Object.fromEntries(lists) };
  };

  const showing = (p: Problem | undefined): Problem | undefined => {
    const at = p?.at;
    if (at === 'hosts' || at === 'commands') setDraft((d) => ({ ...d, usedAt: at }));
    return p;
  };
  const form = useVaultForm({
    fields: { name: nameRef, note: noteRef, hosts: hostsRef, commands: commandsRef, passphrase: passphraseRef, form: submitRef },
    secret: 'passphrase',
    check: () => {
      const [hosts, commands] = [listOf(kind, draft, 'hosts'), listOf(kind, draft, 'commands')];
      setDraft((d) => ({ ...d, hosts, hostText: '', commands, commandText: '' }));
      const adds = addedTo(entry.hosts, hosts, 'hosts').length + addedTo(entry.commands, commands, 'commands').length > 0;
      return showing(wordsProblem(draft) ?? placesProblem(kind, draft) ?? (adds ? noPassphrase(passphrase) : undefined));
    },
    problemFor: (code, text) => showing(problemFrom(code, text, kind, { words: draft, places: draft })),
    send: async () => {
      const changed = changes();
      if (!Object.keys(changed).length) return onCancel();
      const saved = await oide.invoke('vault.editEntry', { id: entry.id, ...changed, ...(more.length ? { passphrase } : {}) });
      setPassphrase('');
      onSaved(saved);
    },
  });

  const { busy } = form;
  const dirty = Object.keys(changes()).length > 0;
  useEffect(() => onState({ dirty, busy }), [onState, dirty, busy]);
  useEffect(() => () => onState({ dirty: false, busy: false }), [onState]);
  // Edit had the focus and is gone. On a phone a field would open the keyboard.
  useEffect(() => (isPhone() ? formRef : nameRef).current?.focus(), []);

  const set = (part: Partial<Draft>) => {
    if (!busy) setDraft((d) => ({ ...d, ...part }));
  };
  const part = { draft, set, form };

  return (
    <form ref={formRef} tabIndex={-1} aria-label={`Edit ${entry.name}`} onSubmit={form.submit} noValidate autoComplete="off" className="flex-1 min-h-0 flex flex-col outline-none">
      <div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4">
        <WordsFields {...part} nameRef={nameRef} noteRef={noteRef} />
        <PlaceFields {...part} kind={kind} hostsRef={hostsRef} commandsRef={commandsRef} />
        {more.length > 0 && (
          <>
            <MoreAccess noun={KINDS[kind].noun} places={more} access={access} />
            <PassphraseField
              ref={passphraseRef}
              hint={`Needed because you added ${[added.hosts.length && 'an address', added.commands.length && 'a command'].filter(Boolean).join(' and ')}.`}
              value={passphrase}
              onChange={form.typing(setPassphrase)}
              readOnly={busy}
              error={form.errorAt('passphrase')}
            />
          </>
        )}
        <FormProblem text={form.errorAt('form')} />
      </div>
      <div className="shrink-0 flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-line">
        <Button size={32} disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button ref={submitRef} size={32} variant="primary" type="submit" loading={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** Who can use the entry at the new places. Access for one use is for the use it was given for, and no other. */
function MoreAccess({ noun, places, access }: { noun: string; places: string[]; access: readonly VaultAccessInfo[] }) {
  const has = whoHas(access.filter((a) => a.how !== 'once'));
  const names: ReactNode[] = places.map((p, i) => (
    <span key={p}>
      {i > 0 && (i === places.length - 1 ? ' and ' : ', ')}
      <span className="font-mono text-[12px] wrap-anywhere">{p}</span>
    </span>
  ));
  return (
    <div role="status" className="flex gap-2.5 items-start px-3 py-2.5 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45] text-ink-2">
      <Icon name="warning" size={16} className="text-warn shrink-0 mt-px" />
      <span className="min-w-0">
        {has ? (
          <>
            {has.who} already {has.many ? 'have' : 'has'} access. {has.many ? 'They' : 'It'} can also use the {noun} for {names} once you save.
          </>
        ) : (
          <>
            Nobody has access yet. Agents you give it to can then use the {noun} for {names} too.
          </>
        )}
      </span>
    </div>
  );
}
