import { useEffect, useRef, useState } from 'react';
import type { VaultAccessInfo, VaultAccessListed, VaultEntrySummary } from '@oide/protocol';
import { Badge, Button, EmptyState, SectionLabel } from '@oide/ui';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { useProjects } from '../../stores/projects';
import { vaultToast } from '../../stores/vault';
import { aboutAccess, holderText, HOW_TEXT, onceText, revokedText } from './access';
import { GiveAccess } from './GiveAccess';
import { Covers } from './parts';
import { sinceDay, usedWhen } from './time';

/** No event says that an `ssh` ended, so while one is connected the list is read again this often. */
export const OPEN_POLL_MS = 5000;

export interface AccessTabProps {
  entry: VaultEntrySummary;
  /** Of this entry, oldest first. */
  access: readonly VaultAccessListed[];
  reload(): void;
  onGiven(given: VaultAccessInfo): void;
  onRevoked(id: string): void;
}

/** The tab Access of an entry: who may use it, with Revoke, and the form to give access in advance. */
export function AccessTab({ entry, access, reload, onGiven, onRevoked }: AccessTabProps) {
  const [giving, setGiving] = useState(false);
  const wordsRef = useRef<HTMLSpanElement>(null);
  const giveRef = useRef<HTMLButtonElement>(null);
  /** What had the focus is gone after this: a screen reader says who has access now. */
  const focusNext = useRef<typeof wordsRef | typeof giveRef>(undefined);
  useEffect(() => {
    const next = focusNext.current?.current;
    if (!next) return;
    focusNext.current = undefined;
    next.focus({ preventScroll: true });
  });

  const inUse = access.some((a) => a.open);
  useEffect(() => {
    if (!inUse) return;
    const timer = setInterval(() => document.hidden || reload(), OPEN_POLL_MS);
    return () => clearInterval(timer);
  }, [inUse, reload]);

  const revoking = useRef(new Set<string>());
  const revoke = async (a: VaultAccessListed) => {
    if (revoking.current.has(a.id)) return;
    revoking.current.add(a.id);
    try {
      const { closed } = await oide.invoke('vault.revokeAccess', { id: a.id });
      vaultToast(aboutAccess(a), revokedText(entry, a, access, closed), 'success');
    } catch (err) {
      if (ipcErrorCode(err) !== 'not_found') {
        vaultToast(aboutAccess(a), `${holderText(a)} can still use ${entry.name}. Access could not be revoked: ${ipcErrorMessage(err)}`, 'error');
        return;
      }
      // Revoked in another window, used up, or its agent is gone.
      vaultToast(aboutAccess(a), `This access of ${holderText(a)} to ${entry.name} had ended already.`, 'info');
    } finally {
      revoking.current.delete(a.id);
    }
    focusNext.current = wordsRef;
    onRevoked(a.id);
  };

  if (giving) {
    return (
      <GiveAccess
        entry={entry}
        access={access}
        onBack={() => {
          focusNext.current = giveRef;
          setGiving(false);
        }}
        onGiven={(given) => {
          focusNext.current = wordsRef;
          setGiving(false);
          onGiven(given);
        }}
      />
    );
  }

  const give = (
    <Button ref={giveRef} icon="plus" onClick={() => setGiving(true)}>
      Give access
    </Button>
  );
  const body = 'flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 px-4 py-4';
  if (!access.length) {
    return (
      <div className={body}>
        <EmptyState
          size="compact"
          title={
            <span ref={wordsRef} tabIndex={-1} className="outline-none">
              Nobody has access
            </span>
          }
          description="Agents can ask for it, and you decide each time."
          action={give}
        />
      </div>
    );
  }
  const names = access.map(holderText);
  return (
    <div className={body}>
      <div className="flex items-center gap-2">
        <SectionLabel as="h3" className="flex-1">
          <span ref={wordsRef} tabIndex={-1} className="outline-none">
            Who has access · {access.length}
          </span>
        </SectionLabel>
        {give}
      </div>
      <ul aria-label="Who has access" className="list-none m-0 p-0 flex flex-col gap-1.5">
        {access.map((a, i) => (
          <AccessRow key={a.id} access={a} ssh={entry.kind === 'ssh-key'} sameName={names.indexOf(names[i]!) !== names.lastIndexOf(names[i]!)} onRevoke={() => void revoke(a)} />
        ))}
      </ul>
      {/* Access for one use says itself what it is for. */}
      {access.some((a) => a.how !== 'once') && <Covers entry={entry}>Everyone here can use it only for</Covers>}
      <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">
        Revoking stops the next use and {entry.kind === 'ssh-key' ? 'closes open SSH connections' : 'any use under way'}. It cannot undo what an agent already did.
      </p>
    </div>
  );
}

/** `sameName`: another row has the same name, so Revoke also says which of the two it ends. */
function AccessRow({ access, ssh, sameName, onRevoke }: { access: VaultAccessListed; ssh: boolean; sameName: boolean; onRevoke: () => void }) {
  const { holder, how, at, usedAt, open } = access;
  const project = useProjects((s) => (holder.kind === 'agent' ? s.list.find((p) => p.id === holder.projectId)?.name : undefined));
  const who = holderText(access);
  const since = `since ${sinceDay(at)}`;
  const facts = [
    ...(holder.kind === 'agent' ? [project ? `Agent in ${project}` : 'Agent', since] : [`S${since.slice(1)}`]),
    open ? (ssh ? 'connected now' : 'in use now') : usedAt === undefined ? 'not used yet' : `used ${usedWhen(usedAt)}`,
  ];
  const once = onceText(access);
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5 rounded-lg border border-line-2 bg-card">
      <div className="flex items-start gap-2">
        <span className="flex-1 min-w-0 flex flex-col gap-[3px]">
          <b className="font-semibold text-[13px] leading-[1.35] wrap-anywhere">{who}</b>
          <span className="text-[12px] leading-[1.45] text-ink-3 wrap-anywhere">{facts.join(' · ')}</span>
          {once !== undefined && (
            <span className="text-[12px] leading-[1.45] text-ink-3">
              Only for <span className="font-mono text-ink-2 line-clamp-3 wrap-anywhere">{once}</span>
            </span>
          )}
        </span>
        <Button variant="danger" aria-label={`Revoke access for ${who}${sameName ? `, ${HOW_TEXT[how].toLowerCase()}` : ''}`} onClick={onRevoke}>
          Revoke
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="ok">{HOW_TEXT[how]}</Badge>
        {holder.kind === 'project' && holder.unattended && <Badge>Autopilot and scheduled agents too</Badge>}
      </div>
    </li>
  );
}
