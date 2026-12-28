import { useEffect, useRef, type ReactNode } from 'react';
import type { VaultEntrySummary, VaultLastUse } from '@oide/protocol';
import { Chip, Icon, SectionLabel } from '@oide/ui';
import { navigate } from '../../stores/router';
import { KINDS, PublicKey } from './parts';
import { dayAndTime } from './time';

/** `added`: just now, on this screen; `made`: oIDE made its SSH key. */
export interface JustAdded {
  made: boolean;
}

/** The tab Details of an entry: everything but its value. */
export function EntryDetails({ entry, use, added }: { entry: VaultEntrySummary; use: VaultLastUse | undefined; added: JustAdded | undefined }) {
  const kind = KINDS[entry.kind];
  const publicKey = entry.publicKey && <PublicKey line={entry.publicKey} />;
  return (
    <>
      {added && (
        <div className="flex flex-col gap-2">
          <AddedText>{added.made ? 'New key made. Copy its public half to the server.' : 'Added. Agents can use it only when you allow it.'}</AddedText>
          {added.made && publicKey}
          {added.made && (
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
      {publicKey && !added?.made && <Part title="Public key">{publicKey}</Part>}
      <Part title={kind.secret}>
        <span role="img" aria-label="Hidden" className="text-ink-3 tracking-[0.15em]">
          ••••••••••••
        </span>
      </Part>
      <Part title="Last used">
        <LastUse use={use} />
      </Part>
    </>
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

/** Takes the focus from the form that was here, so a screen reader says how it went. */
function AddedText({ children }: { children: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <span ref={ref} tabIndex={-1} className="flex items-center gap-1.5 text-[12.5px] leading-[1.45] text-ok outline-none">
      <Icon name="check" size={14} className="shrink-0" />
      {children}
    </span>
  );
}
