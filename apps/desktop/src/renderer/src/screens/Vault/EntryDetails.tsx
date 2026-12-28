import { useEffect, useRef, type ReactNode, type Ref } from 'react';
import type { VaultEntrySummary, VaultLastUse, VaultValue } from '@oide/protocol';
import { Button, Chip, Icon, SectionLabel } from '@oide/ui';
import { navigate } from '../../stores/router';
import type { EntryDialogId } from './EntryDialogs';
import { KINDS, PublicKey } from './parts';
import { dayAndTime } from './time';
import { SHOWN_MS, type Shown } from './useShown';

/** What was just done with the entry on this screen. `made`: oIDE made its SSH key, for a new entry or instead of the old one. */
export interface JustDone {
  what: keyof typeof DONE;
}
const DONE = {
  added: 'Added. Agents can use it only when you allow it.',
  made: 'New key made. Copy its public half to the server.',
  saved: 'Saved.',
  replaced: 'Replaced. Access stays as it was.',
} as const;

/** The tab Details of an entry: everything, and its value while the person has it shown. */
export function EntryDetails({ entry, use, done, shown, onAsk }: { entry: VaultEntrySummary; use: VaultLastUse | undefined; done: JustDone | undefined; shown: Shown; onAsk: (dialog: EntryDialogId) => void }) {
  const kind = KINDS[entry.kind];
  const made = done?.what === 'made';
  const publicKey = entry.publicKey && <PublicKey line={entry.publicKey} />;
  return (
    <>
      {done && (
        <div className="flex flex-col gap-2">
          <DoneText done={done} />
          {made && publicKey}
          {made && (
            <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">
              {entry.hosts.includes('github.com') && 'On GitHub: the repository’s Settings, then Deploy keys. '}The private half stays in the vault.
            </p>
          )}
        </div>
      )}
      <Part title="Note agents can read">{entry.note ? <span className="whitespace-pre-wrap wrap-anywhere">{entry.note}</span> : <span className="text-ink-3">No note.</span>}</Part>
      <Part title="Can be used for">
        <ul className="list-none m-0 p-0 flex flex-wrap gap-1.5">
          {[...entry.hosts, ...entry.commands].map((place) => (
            <li key={place} className="max-w-full flex">
              <Chip className="max-w-full h-auto! min-h-[26px] box-border whitespace-normal! wrap-anywhere font-mono">{place}</Chip>
            </li>
          ))}
        </ul>
      </Part>
      {publicKey && !made && <Part title="Public key">{publicKey}</Part>}
      <Part title={kind.secret}>
        <div className="flex items-center gap-2">
          {shown.value ? (
            <span className="flex-1 min-w-0" />
          ) : (
            <span role="img" aria-label="Hidden" className="flex-1 min-w-0 text-ink-3 tracking-[0.15em]">
              ••••••••••••
            </span>
          )}
          <Button onClick={() => (shown.value ? shown.hide() : onAsk('show'))}>{shown.value ? 'Hide' : 'Show…'}</Button>
          <Button onClick={() => onAsk('copy')}>Copy…</Button>
        </div>
        {shown.value && <ShownValue value={shown.value} />}
        <p role="status" className="m-0 mt-1.5 text-[12.5px] text-ink-3 leading-[1.45]">
          {shown.value ? `Shown. It hides after ${SHOWN_MS / 1000} seconds, or when you leave this window.` : 'Both ask for your passphrase and are written to the log.'}
        </p>
      </Part>
      <Part title="Last used">
        <LastUse use={use} />
      </Part>
    </>
  );
}

/** Below the details. */
export function EntryActions({ editRef, onEdit, onAsk }: { editRef: Ref<HTMLButtonElement>; onEdit: () => void; onAsk: (dialog: EntryDialogId) => void }) {
  return (
    <div className="shrink-0 flex flex-wrap justify-end gap-2 px-4 py-3 border-t border-line">
      <Button size={32} variant="danger" className="mr-auto" onClick={() => onAsk('remove')}>
        Remove…
      </Button>
      <Button size={32} onClick={() => onAsk('replace')}>
        Replace value…
      </Button>
      <Button ref={editRef} size={32} onClick={onEdit}>
        Edit
      </Button>
    </div>
  );
}

/** The value itself, as text: nothing of it is in an attribute. */
function ShownValue({ value }: { value: VaultValue }) {
  const box = (text: string, label?: string) => (
    <div className="mt-1.5 flex flex-col gap-1">
      {label && <span className="text-[12px] text-ink-3">{label}</span>}
      <code className="block max-h-[240px] overflow-y-auto px-3 py-2 rounded-md border border-line-2 bg-chrome font-mono text-[11.5px] leading-[1.55] text-ink-code whitespace-pre-wrap wrap-anywhere select-text">{text}</code>
    </div>
  );
  return (
    <div data-testid="vault-value">
      {value.kind === 'token' && box(value.token)}
      {value.kind === 'login' && (
        <>
          {box(value.username, 'User name')}
          {box(value.password, 'Password')}
        </>
      )}
      {value.kind === 'ssh-key' && box(value.privateKey)}
      {value.kind === 'file' && box(value.content)}
    </div>
  );
}

function LastUse({ use }: { use: VaultLastUse | undefined }) {
  if (!use) return <span className="text-ink-3">Never used.</span>;
  const { at, agent } = use;
  return (
    <>
      {dayAndTime(at)}
      {agent && ' by '}
      {agent?.exists ? (
        <button
          type="button"
          className="border-0 bg-transparent p-0 text-left text-[13px] text-link hover:text-link-hover hover:underline wrap-anywhere touch:min-h-11"
          onClick={() => navigate('focus', { agentId: agent.id })}
        >
          {agent.name}
        </button>
      ) : (
        <span className="wrap-anywhere">{agent?.name}</span>
      )}
    </>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 text-[13px] leading-[1.5]">
      <SectionLabel as="h3">{title}</SectionLabel>
      <div>{children}</div>
    </section>
  );
}

/** Takes the focus from the form or dialog that was here, so a screen reader says how it went. */
function DoneText({ done }: { done: JustDone }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [done]);
  return (
    <span ref={ref} tabIndex={-1} className="flex items-center gap-1.5 text-[12.5px] leading-[1.45] text-ok outline-none">
      <Icon name="check" size={14} className="shrink-0" />
      {DONE[done.what]}
    </span>
  );
}
