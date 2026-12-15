/**
 * One background command in Focus's main pane (route param `commandId`, ADR 0054): the full command,
 * where it runs, when it started, its timeout countdown, status and exit code, the live output tail and
 * Stop. Stop always goes through `StopCommandDialog` first ("The agent keeps running").
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AgentSummary, BackgroundCommandInfo, SubagentInfo } from '@oide/protocol';
import { Button, Dialog, Icon } from '@oide/ui';
import { useKeymapScope } from '../../../lib/useKeymap';
import { commandElapsed, commandLabel, commandStatusMeta, commandStatusText, commandTimeoutLeft, isCommandRunning } from '../model/background';
import { clockText } from '../model/transcript';

/** Where a Stop stands, per command id: in flight, or the reason it failed. */
export interface CommandStopState {
  pending?: boolean;
  error?: string;
}

/** The clock, floored to the second, ticking once a second while `enabled` (a running command is on screen). */
export function useSecondClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000) * 1000);
  useEffect(() => {
    if (!enabled) return;
    setNow(Math.floor(Date.now() / 1000) * 1000);
    const t = setInterval(() => setNow(Math.floor(Date.now() / 1000) * 1000), 1000);
    return () => clearInterval(t);
  }, [enabled]);
  return now;
}

const ROW = 'flex items-center gap-3 px-5 py-3 border-b border-line min-w-0';
const DT = 'text-[11.5px] text-ink-3';
const DD = 'm-0 text-[12.5px] text-ink-2 min-w-0 break-words';

export interface BackgroundCommandViewProps {
  agent: AgentSummary;
  command: BackgroundCommandInfo;
  /** The subagent that started it, when one did. */
  startedBy?: SubagentInfo;
  stop?: CommandStopState;
  onLead(): void;
  onStop(): void;
}

export function BackgroundCommandView({ agent, command: c, startedBy, stop, onLead, onStop }: BackgroundCommandViewProps) {
  const running = isCommandRunning(c);
  const now = useSecondClock(running);
  const meta = commandStatusMeta(c.status);
  const left = commandTimeoutLeft(c, now);
  const label = commandLabel(c, 80);
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className={ROW}>
        <div className="flex flex-col gap-[3px] flex-1 min-w-0">
          <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[12px] text-ink-3 min-w-0 whitespace-nowrap">
            <button type="button" onClick={onLead} className="min-w-0 truncate border-0 bg-transparent p-0 text-link text-[12px] text-left hover:text-link-hover" title={agent.title}>
              {agent.title}
            </button>
            <span aria-hidden="true">›</span>
            <span>Background command</span>
          </nav>
          <h1 className="m-0 text-[17px] font-semibold tracking-[-0.01em] flex items-center gap-2 min-w-0">
            <Icon name="terminal" size={16} className="text-ink-3 shrink-0" />
            <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0" style={{ background: meta.color }} />
            <span className="truncate" title={c.description ?? c.command}>
              {label}
            </span>
          </h1>
          <span className="flex items-center gap-2 text-[12px] text-ink-3 whitespace-nowrap overflow-hidden min-w-0">
            <span className="shrink-0" style={{ color: meta.color }}>
              {commandStatusText(c, now)}
            </span>
            {left !== undefined && <span className="shrink-0">· {left > 0 ? `times out in ${clockText(left)}` : 'past its timeout'}</span>}
            {startedBy && <span className="truncate">· started by {startedBy.name}</span>}
          </span>
        </div>
        {running && (
          <Button size={28} variant="danger" className="!h-[30px] !rounded-[7px] shrink-0" onClick={onStop} disabled={stop?.pending || c.stopRequested} aria-label={`Stop background command ${label}`}>
            {stop?.pending || c.stopRequested ? 'Stopping…' : 'Stop'}
          </Button>
        )}
        {c.status === 'done' && <Icon name="check" size={16} className="text-ok" title="Done" />}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">
        <div className="max-w-[860px] mx-auto flex flex-col gap-4">
          {stop?.error && (
            <div role="alert" className="flex flex-col gap-1 px-3.5 py-2.5 rounded-lg border border-bad-line bg-card text-[12.5px]">
              <span className="text-bad">The command could not be stopped.</span>
              <span className="text-ink-3">{stop.error}</span>
            </div>
          )}
          <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 items-baseline">
            <dt className={DT}>Command</dt>
            <dd className={`${DD} font-mono text-[12px] text-ink-code whitespace-pre-wrap`}>{c.command}</dd>
            {c.description && (
              <>
                <dt className={DT}>Description</dt>
                <dd className={DD}>{c.description}</dd>
              </>
            )}
            <dt className={DT}>Working directory</dt>
            <dd className={`${DD} font-mono text-[12px]`}>{agent.worktreePath ?? 'The agent’s folder'}</dd>
            <dt className={DT}>Started at</dt>
            <dd className={DD}>{new Date(c.startedAt).toLocaleString()}</dd>
            <dt className={DT}>{running ? 'Running for' : 'Ran for'}</dt>
            <dd className={DD}>{clockText(commandElapsed(c, now))}</dd>
            {c.timeoutMs !== undefined && (
              <>
                <dt className={DT}>Timeout</dt>
                <dd className={DD}>
                  {clockText(c.timeoutMs)}
                  {left !== undefined ? ` · ${left > 0 ? `${clockText(left)} left` : 'past its timeout'}` : ''}
                </dd>
              </>
            )}
            <dt className={DT}>Status</dt>
            <dd className={DD} style={{ color: meta.color }}>
              {meta.label}
              {c.stopRequested && running ? ' · stop requested' : ''}
            </dd>
            {!running && (
              <>
                <dt className={DT}>Exit code</dt>
                <dd className={`${DD} font-mono`}>{c.exitCode ?? 'not reported'}</dd>
              </>
            )}
          </dl>
          <OutputTail text={c.outputTail} running={running} />
        </div>
      </div>
    </div>
  );
}

/** The last ~4 KB of output, pinned to the bottom while you are reading the bottom. */
function OutputTail({ text, running }: { text?: string; running: boolean }) {
  const ref = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <section aria-label="Output" className="flex flex-col gap-1.5">
      <h2 className="m-0 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">Output</h2>
      {text ? (
        <pre
          ref={ref}
          tabIndex={0}
          aria-label="Output tail"
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="m-0 max-h-[50vh] overflow-auto px-3 py-2 rounded-lg border border-line-2 bg-chrome font-mono text-[11.5px] leading-[1.6] text-ink-3 whitespace-pre-wrap break-words"
        >
          {text}
        </pre>
      ) : (
        <span className="text-[12px] text-ink-3">
          {running ? 'No output yet. oIDE shows it once the agent reads the command’s output or it finishes.' : 'No output was reported.'}
        </span>
      )}
    </section>
  );
}

/** "Stop this command?": the one confirm every Stop of a background command goes through. */
export function StopCommandDialog({ command, onCancel, onConfirm }: { command?: BackgroundCommandInfo; onCancel(): void; onConfirm(): void }) {
  // Modal: J / K / Y / D must not reach the screen underneath while the confirm is open.
  useKeymapScope('focus-stop-command', {}, { modal: true, enabled: !!command });
  return (
    <Dialog
      open={!!command}
      onClose={onCancel}
      title="Stop this command? The agent keeps running."
      description={command ? commandLabel(command, 80) : undefined}
      footer={
        <>
          <Button size={32} className="!rounded-md !px-3.5 !text-[13px]" onClick={onCancel}>
            Cancel
          </Button>
          <Button size={32} variant="danger" className="!rounded-md !px-3.5 !text-[13px]" onClick={onConfirm}>
            Stop command
          </Button>
        </>
      }
    >
      {command && <p className="m-0 font-mono text-[12px] text-ink-2 whitespace-pre-wrap break-words max-h-[160px] overflow-auto">{command.command}</p>}
    </Dialog>
  );
}
