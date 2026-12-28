/**
 * How long the steps of the line take and how long finished work waits (docs/wiki/pages/screen-wall.md › What landed and
 * how long steps take), from the runs `autopilot.runs` answers. Pure. Whatever the runs do not say is undefined, and the
 * line then shows nothing for it.
 */
import type { AgentSummary, LineNode, LineRun } from '@oide/protocol';
import { formatDuration } from '../../../lib/format';
import { lineStepOf } from '../../../lib/line';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The steps whose time the runs record. */
export type TimedStep = 'working' | 'checking' | 'ready';

/**
 * The column a stage of a run belongs to. Work submitted with no gate at all stays on `checks` until its merge, but
 * nothing checks it: it waits for the person. After a failed gate the work is back in Working (`GATE_MARK` in lib/line.ts).
 */
function stepOfStage(node: LineNode, run: LineRun): TimedStep | undefined {
  switch (node) {
    case 'setup':
    case 'build':
      return 'working';
    case 'checks':
      return !run.gate && run.rounds === 0 && !run.steps.some((s) => s.node === 'review') ? 'ready' : 'checking';
    case 'review':
      return 'checking';
    case 'needs_you':
      return run.gate === 'failed' ? 'working' : 'ready';
    case 'landing':
      return 'ready';
    default:
      return undefined;
  }
}

/** The median time a run spends in each step, all its visits added up. A run still in a step does not count for it yet. */
export function usualTimes(runs: readonly LineRun[]): Partial<Record<TimedStep, number>> {
  const times: Record<TimedStep, number[]> = { working: [], checking: [], ready: [] };
  for (const run of runs) {
    const spent: Partial<Record<TimedStep, number>> = {};
    for (const s of run.steps) {
      const step = stepOfStage(s.node, run);
      if (step && s.ms) spent[step] = (spent[step] ?? 0) + s.ms;
    }
    const last = run.steps.at(-1);
    if (run.outcome === 'open' && last) {
      const now = stepOfStage(last.node, run);
      if (now) delete spent[now];
    }
    for (const [step, ms] of Object.entries(spent) as Array<[TimedStep, number]>) times[step].push(ms);
  }
  const usual: Partial<Record<TimedStep, number>> = {};
  for (const [step, list] of Object.entries(times) as Array<[TimedStep, number[]]>) {
    list.sort((a, b) => a - b);
    // Nearest rank, as `autopilot.runs` takes its own medians.
    if (list.length) usual[step] = list[Math.ceil(list.length / 2) - 1]!;
  }
  return usual;
}

/** Since when a finished agent waits: its open run's last step, if that step is one where finished work waits. */
function waitsSince(agent: AgentSummary, run: LineRun | undefined): number | undefined {
  const last = run?.outcome === 'open' ? run.steps.at(-1) : undefined;
  if (!last || stepOfStage(last.node, run!) !== 'ready') return undefined;
  // The runs were read before its gate ended: that step is when the checks began, not the wait.
  if (last.node === 'checks' && agent.verification) return undefined;
  return last.at;
}

/**
 * The agents in Finished that wait for the person: how many, and since when the oldest one with a known time waits.
 * `landsItself`: the work oIDE lands on its own, which waits for nobody.
 */
export function readyWait(agents: readonly AgentSummary[], runs: readonly LineRun[], landsItself: (a: AgentSummary) => boolean = () => false): { count: number; since: number | undefined } {
  const ready = agents.filter((a) => lineStepOf(a) === 'ready' && !landsItself(a));
  const since = ready.flatMap((a) => waitsSince(a, runs.find((r) => r.agentId === a.id)) ?? []);
  return { count: ready.length, since: since.length ? Math.min(...since) : undefined };
}

/** The oldest wait is longer than usual, in the minutes the line shows. */
const isLate = (waitMs: number | undefined, usualMs: number | undefined): waitMs is number =>
  waitMs !== undefined && usualMs !== undefined && Math.floor(waitMs / MINUTE) > Math.floor(usualMs / MINUTE);

const stepTime = (ms: number) => (ms < MINUTE ? 'under 1m' : formatDuration(ms));

/** "Usually 48m each"; under Finished "Usually 6m", or "Usually 6m, now 19m" when the oldest one waits longer. */
export function usualText(step: TimedStep, usualMs: number | undefined, waitMs?: number): { text: string; late: boolean } | undefined {
  if (usualMs === undefined) return undefined;
  if (step !== 'ready') return { text: `Usually ${stepTime(usualMs)} each`, late: false };
  const late = isLate(waitMs, usualMs);
  return { text: `Usually ${stepTime(usualMs)}${late ? `, now ${formatDuration(waitMs)}` : ''}`, late };
}

export interface LineSentence {
  /** Merging holds the line up: finished work waits longer than it usually does. */
  slowest: boolean;
  text: string;
}

/**
 * The sentence in the bar. Undefined when finished work waits but no run says since when. `needs`: the agents that need the
 * person (`isNeedsYou`); with nothing finished to wait for, the sentence names them, so it never reads as "nothing to do".
 */
export function lineSentence({ ready, needs = 0, waitMs, usualMs }: { ready: number; needs?: number; waitMs?: number | undefined; usualMs?: number | undefined }): LineSentence | undefined {
  if (ready === 0) return { slowest: false, text: needs ? `Nothing finished is waiting, but ${needs} ${needs === 1 ? 'agent needs' : 'agents need'} you.` : 'Nothing finished is waiting for you.' };
  if (waitMs === undefined) return undefined;
  return { slowest: isLate(waitMs, usualMs), text: `Finished work has waited up to ${formatDuration(Math.max(MINUTE, waitMs))} for you.` };
}

/** Fewer than this many landings, or less than an hour of them, say nothing about a pace. */
const PACE_MIN_LANDED = 3;

/** "4 an hour": the pace since the first landing of the day (`landedAt` in any order). */
export function landedPace(landedAt: readonly number[], now: number): string | undefined {
  if (landedAt.length < PACE_MIN_LANDED) return undefined;
  const span = now - Math.min(...landedAt);
  if (span < HOUR) return undefined;
  const pace = Math.round((landedAt.length * HOUR) / span);
  return pace >= 1 ? `${pace} an hour` : undefined;
}
