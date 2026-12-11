/**
 * Which member broke a failed gate batch (ADR 0050 amendment 2026-12-11, wiki verification.md › Gate batches ›
 * Attribution). Pure: it says which members to check next and reads the answers; GateBatchService and ChecksService
 * run the checks.
 *
 * - `failing`: a group known to fail together, not narrowed down yet. Its first half is checked; a half that passes
 *   leaves the failure in the other half (no run spent on that one whole), a half that fails becomes `failing`.
 * - `rest`: members nothing is known about. Once a failure is pinned on one member it explains the failed groups it was
 *   in, so everyone else is checked together in one run before anyone is suspected again.
 * - One member alone is always its own ordinary run in its own worktree: only that can send a failure to a builder.
 * - A group that fails while each of its parts passes fails only together (`together`).
 * - After `2·⌈log2 n⌉` runs everyone left runs alone.
 *
 * Any answer about any of its members is evidence, whoever asked for it: the answers need not follow `next`.
 */

/** `unanswered`: the machine, or anything else that says nothing about the work. `left`: no longer the work that was batched. */
export type HuntAnswer = 'passed' | 'failed' | 'unanswered' | 'left';

/** Bisection runs a failed batch of `n` may cost before everyone left runs alone. */
export function huntBound(n: number): number {
  return 2 * Math.ceil(Math.log2(Math.max(2, n)));
}

export class BatchHunt {
  private failing: string[];
  private rest: string[] = [];
  /** The whole group `failing` was narrowed from by passes: what fails together when every part of it passes. */
  private failedGroup: string[] | undefined;
  private suspect: string | undefined;
  private runs = 0;
  private readonly bound: number;
  /** Members whose own run failed. */
  readonly culprits: string[] = [];
  /** Groups that failed although each part of them passed. */
  readonly together: string[][] = [];

  /**
   * `members`: likeliest culprit first (`rankSuspects`). `suspect`: the one member the failures point at, if any:
   * it is checked alone first.
   */
  constructor(members: readonly string[], suspect?: string) {
    this.failing = [...members];
    this.failedGroup = [...members];
    this.suspect = suspect !== undefined && members.includes(suspect) ? suspect : undefined;
    this.bound = huntBound(members.length);
  }

  /** Still to be judged: passing members, culprits and those that left are out. */
  has(agentId: string): boolean {
    return this.failing.includes(agentId) || this.rest.includes(agentId);
  }

  get done(): boolean {
    return !this.failing.length && !this.rest.length;
  }

  /** The bound is used up: everyone left runs alone, in any order. */
  get everyoneAlone(): boolean {
    return this.runs >= this.bound;
  }

  /** The members to check next: one (its own run) or a group on one stacked tree. Empty when done. */
  next(): string[] {
    if (this.everyoneAlone) return [...this.failing, ...this.rest].slice(0, 1);
    if (this.suspect !== undefined && this.failing.includes(this.suspect)) return [this.suspect];
    if (this.failing.length) return this.failing.slice(0, Math.max(1, Math.floor(this.failing.length / 2)));
    return [...this.rest];
  }

  /** How a check of `group` (only its members still to be judged count) ended. */
  answer(group: readonly string[], a: HuntAnswer): void {
    const ids = group.filter((id) => this.has(id));
    if (!ids.length) return;
    if (a !== 'left') this.runs++;
    const inFailing = ids.some((id) => this.failing.includes(id));
    const without = (list: readonly string[]) => list.filter((id) => !ids.includes(id));
    if (a === 'failed' && group.length > 1) {
      // Narrower than what was known: the others of the failed group may be fine.
      this.rest = [...without(this.failing), ...without(this.rest)];
      this.failing = ids;
      this.failedGroup = ids;
      return;
    }
    if (a === 'failed') this.culprits.push(ids[0]!);
    this.failing = without(this.failing);
    this.rest = without(this.rest);
    if (!inFailing) return;
    if (a !== 'passed') {
      // The failure is explained, or went with the member that left or gave no answer: nothing is known about the others.
      this.rest = [...this.failing, ...this.rest];
      this.failing = [];
      this.failedGroup = undefined;
    } else if (!this.failing.length && this.failedGroup) {
      this.together.push(this.failedGroup);
      this.failedGroup = undefined;
    }
  }
}

/** `src/a.test.ts` → `src/a`; `src/a.ts` → `src/a`: a test and the file it sits beside share it. */
function stem(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/(?:\.(?:test|spec))?\.[cm]?[jt]sx?$/, '');
}

/** The failing test file, or the source file beside it. Runners name files from their package's folder: a suffix counts. */
function touches(changed: string, failing: string): boolean {
  const c = stem(changed);
  const f = stem(failing);
  return c === f || c.endsWith(`/${f}`);
}

/**
 * Members by how many of the batch's failing test files their changes touch, most first (equal: as batched, oldest
 * submit first). `suspect`: the only member that touches any.
 */
export function rankSuspects(members: ReadonlyArray<{ agentId: string; changed: readonly string[] }>, failingFiles: readonly string[]): { order: string[]; suspect?: string } {
  const scored = members.map((m) => ({ id: m.agentId, score: failingFiles.filter((f) => m.changed.some((c) => touches(c, f))).length }));
  const hit = scored.filter((s) => s.score > 0);
  const order = [...scored].sort((a, b) => b.score - a.score).map((s) => s.id);
  return { order, ...(hit.length === 1 ? { suspect: hit[0]!.id } : {}) };
}
