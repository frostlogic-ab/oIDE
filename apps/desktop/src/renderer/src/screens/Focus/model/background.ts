/**
 * Background commands in Focus (ADR 0054): the sidebar rows, the command view and the Inspector's
 * "Background commands" section all read `AgentSummary.backgroundCommands` through these helpers.
 */
import type { BackgroundCommandInfo, BackgroundCommandStatus } from '@oide/protocol';
import { clockText } from './transcript';

export const isCommandRunning = (c: Pick<BackgroundCommandInfo, 'status'>): boolean => c.status === 'running';

/** The row's name: the agent's description of it, else the start of its first command line. */
export function commandLabel(c: Pick<BackgroundCommandInfo, 'command' | 'description'>, max = 48): string {
  const text = c.description?.trim() || c.command.split('\n').find((l) => l.trim())?.trim() || c.command.trim() || 'Background command';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const STATUS: Record<BackgroundCommandStatus, { color: string; label: string }> = {
  running: { color: 'var(--color-ok)', label: 'running' },
  done: { color: 'var(--color-ink-3)', label: 'done' },
  failed: { color: 'var(--color-bad)', label: 'failed' },
  'timed-out': { color: 'var(--color-warn)', label: 'timed out' },
  stopped: { color: 'var(--color-ink-3)', label: 'stopped' },
};

export const commandStatusMeta = (s: BackgroundCommandStatus): { color: string; label: string } => STATUS[s];

/** How long it ran: until now while running, else until it ended. */
export function commandElapsed(c: Pick<BackgroundCommandInfo, 'startedAt' | 'endedAt'>, now: number): number {
  return Math.max(0, (c.endedAt ?? now) - c.startedAt);
}

/** Time left before the CLI kills it; undefined when no limit is known or it has ended. */
export function commandTimeoutLeft(c: Pick<BackgroundCommandInfo, 'status' | 'startedAt' | 'timeoutMs'>, now: number): number | undefined {
  if (!isCommandRunning(c) || !c.timeoutMs) return undefined;
  return Math.max(0, c.startedAt + c.timeoutMs - now);
}

/** "running 1m 12s", "done · exit 0", "failed · exit 2 · ran 3m 4s", "stopped · ran 40s". */
export function commandStatusText(c: BackgroundCommandInfo, now: number): string {
  const ran = clockText(commandElapsed(c, now));
  if (isCommandRunning(c)) return `running ${ran}`;
  const exit = c.exitCode !== undefined ? ` · exit ${c.exitCode}` : '';
  return `${STATUS[c.status].label}${exit} · ran ${ran}`;
}

/** Running first (oldest first, as the summary keeps them), then the finished ones, newest end first. */
export function splitCommands(list: readonly BackgroundCommandInfo[]): { running: BackgroundCommandInfo[]; finished: BackgroundCommandInfo[] } {
  const running = list.filter(isCommandRunning);
  const finished = list.filter((c) => !isCommandRunning(c)).sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));
  return { running, finished };
}

/** `toolUseId → command id`, for the transcript's "Open" link on the Bash line that launched one. */
export function commandsByToolUse(list: readonly BackgroundCommandInfo[]): Record<string, string> {
  return Object.fromEntries(list.map((c) => [c.toolUseId, c.id]));
}
