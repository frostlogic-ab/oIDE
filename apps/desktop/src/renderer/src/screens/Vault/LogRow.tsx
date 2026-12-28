import { useId, useRef, useState, type ReactNode } from 'react';
import type { VaultAccessInfo, VaultLogDecision, VaultLogEntryRef } from '@oide/protocol';
import { Badge, Button, Icon, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { VisibleText } from '../../lib/visibleText';
import { navigate } from '../../stores/router';
import { toast } from '../../stores/ui';
import { DECISIONS, decisionText, resultText, secretInText, starterText, targetText, whoText, type LogAsk, type LogItem } from './log';
import { clockTime, whenText } from './time';

export interface LogRowProps {
  item: LogItem;
  open: boolean;
  onToggle(): void;
  /** In the log of the whole Vault: says which entry it was. */
  withEntry: boolean;
  /** The entry is not in the Vault any more. */
  removed(id: string): boolean;
  /** Who has access now. */
  access: readonly VaultAccessInfo[];
  /** The agent can be opened. */
  exists(agent: string): boolean;
}

/** One row of the log of an entry and of the whole Vault. What an agent did opens; the person's own actions are plain rows. */
export function LogRow({ item, open, onToggle, withEntry, removed, access, exists }: LogRowProps) {
  const details = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const entry = withEntry && item.entry && <EntryName entry={item.entry} removed={!(item.kind === 'own' && item.system) && removed(item.entry.id)} />;
  const row = 'w-full box-border flex items-start gap-2.5 px-3 py-2.5 border-0 text-left';
  const inside = (
    <>
      <span className="w-9 shrink-0 font-mono text-[11.5px] leading-[17px] text-ink-3">{clockTime(item.at)}</span>
      <span className="flex-1 min-w-0 flex flex-col gap-1">
        <span className="flex items-baseline gap-2">
          <span className={cn('flex-1 min-w-0 truncate text-[13px] leading-[17px]', item.kind === 'ask' ? 'font-semibold text-ink' : 'text-ink-2')}>
            {item.kind === 'own' ? <VisibleText text={item.text} /> : item.kind === 'access' ? 'You' : item.agent ? <VisibleText text={item.agent.name} /> : 'An agent'}
          </span>
          {item.kind !== 'own' && item.project && <span className="shrink-0 max-w-[45%] truncate text-[12px] text-ink-3">{item.project.name}</span>}
        </span>
        {entry}
        {item.kind === 'ask' && <AskLines ask={item} open={open} />}
        {item.kind === 'access' && (
          <Meta decision={item.decision}>
            by you
            {item.agent ? (
              <>
                , for <VisibleText text={item.agent.name} />
              </>
            ) : (
              item.decision !== 'revoked' && `, for all its agents${item.unattended ? ', also those of Autopilot and schedules' : ''}`
            )}
          </Meta>
        )}
      </span>
      <Icon name={open ? 'chevron-up' : 'chevron-down'} size={14} className={cn('shrink-0 text-ink-3', item.kind !== 'ask' && 'invisible')} />
    </>
  );
  return (
    <li data-log-row={item.key} data-open={open || undefined} className="border-t border-line first:border-t-0">
      {item.kind === 'ask' ? (
        <button ref={toggle} type="button" aria-expanded={open} aria-controls={open ? details : undefined} onClick={onToggle} className={cn(row, 'focus-visible:outline-offset-[-2px]', open ? 'bg-raised' : 'bg-transparent hover:bg-raised')}>
          {inside}
        </button>
      ) : (
        <div className={row}>{inside}</div>
      )}
      {open && item.kind === 'ask' && (
        <div id={details} className="px-3 pt-1 pb-3 bg-raised">
          <Details ask={item} />
          <Actions ask={item} access={access.find((a) => a.id === item.access?.id)} exists={exists} onRevoked={() => toggle.current?.focus({ preventScroll: true })} />
        </div>
      )}
    </li>
  );
}

function EntryName({ entry, removed }: { entry: VaultLogEntryRef; removed: boolean }) {
  return (
    <span className="text-[12px] text-ink-2 truncate">
      {entry.name ?? 'An entry'} {removed && <span className="text-ink-3">(removed)</span>}
    </span>
  );
}

/** What the agent said and wanted, and what came of it. An open row has most of it below. */
function AskLines({ ask, open }: { ask: LogAsk; open: boolean }) {
  const result = ask.result && resultText(ask.result, ask.target);
  return (
    <>
      {!open && ask.reason !== undefined && (
        <span className="text-[12px] leading-[1.45] text-ink-2 line-clamp-2 wrap-anywhere">
          <Quoted text={ask.reason} />
        </span>
      )}
      {!open && ask.target && (
        <span className="font-mono text-[11.5px] text-ink-code truncate">
          <VisibleText text={targetText(ask.target)} code />
        </span>
      )}
      <Meta decision={ask.decision ?? 'no-answer'}>
        {whoText(ask)}
        {!open && result && (
          <>
            {' · '}
            <span className={ask.result?.ok ? 'text-ink-3' : 'text-bad'}>{result.text}</span>
          </>
        )}
      </Meta>
    </>
  );
}

/** The agent's own words. */
const Quoted = ({ text }: { text: string }): ReactNode => (
  <>
    “<VisibleText text={text} />”
  </>
);

function Meta({ decision, children }: { decision: VaultLogDecision; children: ReactNode }) {
  const { word, tone } = DECISIONS[decision];
  return (
    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-3">
      <Badge tone={tone}>{word}</Badge>
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </span>
  );
}

function Details({ ask }: { ask: LogAsk }) {
  const { startedBy, work, reason, target, askedAt, decidedAt, decision, result } = ask;
  const allowed = decision !== undefined && decision !== 'denied' && decision !== 'no-answer';
  // Only when it is another minute than the decision.
  const asked = askedAt !== undefined && decidedAt !== undefined && whenText(askedAt) !== whenText(decidedAt) ? askedAt : undefined;
  return (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12.5px] leading-[1.45]">
      {startedBy && (
        <Fact name="Started by">
          <VisibleText text={starterText(startedBy)} />
        </Fact>
      )}
      {work && (
        <Fact name={work.kind === 'card' ? 'Card' : 'Schedule'}>
          <VisibleText text={work.name} />
        </Fact>
      )}
      {reason !== undefined && (
        <Fact name="Reason" className="whitespace-pre-wrap">
          <Quoted text={reason} />
        </Fact>
      )}
      {target && 'host' in target && <Fact name="Host" code={target.host} />}
      {target && 'host' in target && target.method && <Fact name="Request" code={`${target.method} ${target.path ?? ''}`.trim()} />}
      {target && 'command' in target && <Fact name="Command" code={target.command} />}
      {target && 'command' in target && target.secretIn && <Fact name="Value goes in">{secretInText(target.secretIn)}</Fact>}
      {asked !== undefined && <Fact name="Asked">{capital(whenText(asked))}</Fact>}
      <Fact name="Decision">{decisionText(ask)}</Fact>
      {(result || allowed) && <Fact name="Result">{result ? resultText(result, target).more : 'Not used yet, or not finished.'}</Fact>}
    </dl>
  );
}

const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

function Fact({ name, code, className, children }: { name: string; code?: string; className?: string; children?: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{name}</dt>
      <dd className={cn('m-0 min-w-0 wrap-anywhere', className)}>
        {code === undefined ? (
          children
        ) : (
          <span className="font-mono text-[12px] whitespace-pre-wrap">
            <VisibleText text={code} code />
          </span>
        )}
      </dd>
    </>
  );
}

/** `access`: what let the agent in, if it still does. */
function Actions({ ask, access, exists, onRevoked }: { ask: LogAsk; access: VaultAccessInfo | undefined; exists(agent: string): boolean; onRevoked(): void }) {
  const [busy, setBusy] = useState(false);
  const { agent } = ask;
  const canOpen = agent && exists(agent.id);
  if (!canOpen && !access) return null;
  const revoke = async (id: string) => {
    setBusy(true);
    try {
      const { closed } = await oide.invoke('vault.revokeAccess', { id });
      toast(`Access revoked.${closed ? ` ${closed} ${closed === 1 ? 'use was' : 'uses were'} stopped.` : ''}`, 'success');
      // The button goes with the access.
      onRevoked();
    } catch (err) {
      toast(`Could not revoke the access: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {canOpen && <Button onClick={() => navigate('focus', { agentId: agent.id })}>Open agent</Button>}
      {access && (
        <Button variant="danger" loading={busy} onClick={() => void revoke(access.id)}>
          Revoke access for {access.holder.kind === 'project' ? access.holder.name : 'this agent'}
        </Button>
      )}
    </div>
  );
}
