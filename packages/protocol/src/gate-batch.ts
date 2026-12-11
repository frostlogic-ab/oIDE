import { z } from 'zod';
import type { ChecksRun } from './agent.js';

/**
 * Words for gate batches (ADR 0050, wiki verification.md › Gate batches), shared by the Wall tile, Review, the status
 * bar and main's board comments, so each says the same thing about the same run.
 */

type BatchRun = Pick<ChecksRun, 'state' | 'checks' | 'waiting' | 'waitingUntil' | 'batch' | 'together' | 'failedBatch' | 'environment'>;

/**
 * How a finished gate batch ended, once its hunt for the member that broke it is over (telemetry `gate_batch`, the
 * `gate_batch` flow event): `passed` together; failed, and the hunt pinned it on a member (`culprit_found`); every check
 * that failed fails on what the work lands on too (`base_failing`); failed, and its members pass on their own and fail only
 * together (`together_only`); no answer, too few to stack or a hunt that ended without one, so its members ran alone
 * (`fell_back`); stopped by a member that changed, worked again or was cancelled, or by a quit (`cancelled`).
 */
export const GATE_BATCH_ENDS = ['passed', 'culprit_found', 'base_failing', 'together_only', 'fell_back', 'cancelled'] as const;
export const GateBatchEnd = z.enum(GATE_BATCH_ENDS);
export type GateBatchEnd = z.infer<typeof GateBatchEnd>;
/** The ends that are a failed batch: its checks failed together. */
export const GATE_BATCH_FAILED: readonly GateBatchEnd[] = ['culprit_found', 'base_failing', 'together_only'];

const others = (n: number) => `${n} ${n === 1 ? 'other' : 'others'}`;

/**
 * The checks step while a run is part of a gate batch: "together with 3 others", "waiting up to 2 min for more
 * submissions" (the planner holds a free slot), "finding which change failed" (its batch failed). Undefined for any
 * other run, and for one that ended.
 */
export function gateBatchStepText(run: Pick<BatchRun, 'state' | 'waiting' | 'waitingUntil' | 'together' | 'failedBatch'> | undefined, now = Date.now()): string | undefined {
  if (!run || (run.state !== 'queued' && run.state !== 'running')) return undefined;
  if (run.state === 'queued' && run.waiting === 'accept') return undefined;
  if (run.failedBatch) return 'finding which change failed';
  if (run.state === 'running') return run.together ? `together with ${others(run.together.length - 1)}` : undefined;
  if (run.waiting !== 'batch') return undefined;
  const ms = (run.waitingUntil ?? now) - now;
  if (ms <= 0) return 'waiting for more submissions';
  return `waiting up to ${ms <= 60_000 ? `${Math.ceil(ms / 1000)} s` : `${Math.ceil(ms / 60_000)} min`} for more submissions`;
}

/**
 * How a finished run that was part of a gate batch ended for its agent. `together`: passed with the other members.
 * `cleared`: its batch failed, and it passed since (`with` others in a smaller group, 0 when alone). `failed`: its batch
 * failed, and so did the run of this work alone; `whose` failure that is, the gate says once it compared with main
 * (`pending` until then: only `own` is pinned on this work). Undefined: in no batch, not finished, or no answer (the machine).
 */
export type GateBatchResult = { kind: 'together'; with: number } | { kind: 'cleared'; with: number; culprits: string[] } | { kind: 'failed'; whose: 'own' | 'main' | 'unknown' | 'pending' };

export function gateBatchResult(run: BatchRun | undefined, agentId: string): GateBatchResult | undefined {
  if (!run || run.state !== 'done' || run.environment || (!run.batch && !run.failedBatch)) return undefined;
  const passed = run.checks.every((c) => c.status === 'passed' || c.status === 'flaky');
  // A batch's failing rows on a member's run are main's failure (`batch.mainFails`): only a run of this work alone says more.
  if (!passed) return run.failedBatch && !run.batch && run.checks.some((c) => c.status === 'failed' || c.status === 'timed-out') ? { kind: 'failed', whose: run.failedBatch.failure ?? 'pending' } : undefined;
  const size = run.batch ? run.batch.size - 1 : 0;
  if (!run.failedBatch) return { kind: 'together', with: size };
  return { kind: 'cleared', with: size, culprits: run.failedBatch.culprits.filter((id) => id !== agentId) };
}

/** "; the failure was Add search's" / "; the failures were A's and B's"; empty while none is pinned on a member. */
function culpritText(culprits: readonly string[], titleOf: (id: string) => string | undefined): string {
  if (!culprits.length) return '';
  const names = culprits.map((id) => `${titleOf(id)?.replace(/\s+/g, ' ').trim().slice(0, 120) || 'another agent'}'s`);
  if (names.length === 1) return `; the failure was ${names[0]}`;
  return `; the failures were ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Review's line for a finished run: "Passed together with 2 others", "Passed with 1 other; the failure was Add search's", "Failed when checked on its own", "Failed when checked on its own, and main fails too". */
export function gateBatchResultText(o: GateBatchResult, titleOf: (id: string) => string | undefined): string {
  if (o.kind === 'together') return `Passed together with ${others(o.with)}`;
  if (o.kind === 'failed') return `Failed when checked on its own${o.whose === 'main' ? ', and main fails too' : ''}`;
  return `${o.with ? `Passed with ${others(o.with)}` : 'Passed when checked on its own'}${culpritText(o.culprits, titleOf)}`;
}

/**
 * The one line on each member's board card, by oIDE: "Checks passed together with 2 others". Undefined while the gate
 * has not said whose failure it is: a line is written once, so never a guess.
 */
export function gateBatchCardLine(o: GateBatchResult, titleOf: (id: string) => string | undefined): string | undefined {
  if (o.kind === 'together') return `Checks passed together with ${others(o.with)}`;
  if (o.kind === 'failed') {
    if (o.whose === 'pending') return undefined;
    return `Checks failed on this work alone, after the batch it was in failed${o.whose === 'own' ? '; the failure is its own' : o.whose === 'main' ? "; main fails them too, so the failure is main's" : ''}`;
  }
  return `${o.with ? `Checks passed with ${others(o.with)}` : 'Checks passed on this work alone'}, after the batch it was in failed${culpritText(o.culprits, titleOf)}`;
}

/** Whether a comment is one of `gateBatchCardLine`'s. */
export function isGateBatchCardLine(text: string): boolean {
  return /^Checks (?:passed (?:together )?with \d+ others?|passed on this work alone|failed on this work alone)(?:$|,)/.test(text);
}

/** What ends a batch for a member, so its card gets one line per batch: the failed batch it came from, else the batch that passed. */
export function gateBatchKey(run: Pick<ChecksRun, 'batch' | 'failedBatch'>): string | undefined {
  return run.failedBatch?.id ?? run.batch?.id;
}

/**
 * The status bar's line while gate batches run: "Checks · 3 together · 2 waiting" ("5 together in 2 batches"). `waiting`
 * counts runs queued for a slot. Undefined while no batch runs.
 */
export function gateBatchStatusLine(runs: ReadonlyArray<ChecksRun | undefined>): string | undefined {
  const groups = new Set<string>();
  let together = 0;
  let waiting = 0;
  for (const r of runs) {
    if (r?.state === 'queued') waiting++;
    if (r?.state !== 'running' || !r.together) continue;
    together++;
    groups.add(r.together.join('\n'));
  }
  if (!together) return undefined;
  return ['Checks', `${together} together${groups.size > 1 ? ` in ${groups.size} batches` : ''}`, ...(waiting ? [`${waiting} waiting`] : [])].join(' · ');
}
