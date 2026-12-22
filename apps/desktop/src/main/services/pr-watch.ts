import type { PrInfo, PrLookup } from '@oide/git';
import type { AgentPrInfo, AgentSummary } from '@oide/protocol';

/**
 * Pull request state for agents' branches, from the user's own `gh` (docs/wiki/pages/screen-wall.md,
 * "Pull requests"). Rate-limit friendly by design:
 *
 * - Polls only agents whose PR is open or draft, plus a one-time lookup per agent per session to
 *   find a PR opened outside oIDE (finished agents only). Lookups run one at a time.
 * - Runs after the background fetch (Settings › Agents › Fetch interval) and on window focus
 *   (at most every FOCUS_MIN_MS); never while offline, never when gh is missing or signed out.
 * - While a PR's CI checks are still running, `poll('checks')` (every CHECKS_POLL_MS from the git
 *   service) looks at just those PRs, so the tile's CI indicator follows the run. It stops by itself
 *   once every check finished; offline, backoff and a missing gh skip it like any other round. A PR
 *   oIDE asked GitHub to auto-merge is followed the same way until it merges or auto-merge is off.
 * - A gh error stops the round and backs off exponentially (interval × 2^n, capped at MAX_BACKOFF_MS).
 *
 * A PR seen merged hands the agent to `onMerged` (archive with reason `merged`), once. A merged or
 * closed PR the agent did not know yet must hold its branch (`ownsPr`): branch names get reused. Every PR
 * looked at goes to `onPr` (PR auto-fix: conflicts with the base, failing CI; auto-merge through the
 * forge) after it was stored.
 */
export const FOCUS_MIN_MS = 2 * 60_000;
export const MAX_BACKOFF_MS = 2 * 60 * 60_000;
/** How often PRs with running CI checks are looked at again. */
export const CHECKS_POLL_MS = 60_000;
/** After a push, how long a PR without checks yet is still watched for CI to start. */
export const CHECKS_EXPECT_MS = 10 * 60_000;
const MIN_INTERVAL_MS = 60_000;

/** Statuses at which an agent's branch may have a PR worth discovering (its work is done or paused). */
const DISCOVER: ReadonlySet<AgentSummary['status']> = new Set(['ready-for-review', 'has-question', 'turn-ended', 'waiting-on-job', 'stopped', 'done', 'error', 'paused']);

export type PollReason = 'timer' | 'focus' | 'manual' | 'checks';
export type PollSkip = 'busy' | 'offline' | 'backoff' | 'throttled' | 'gh-unavailable';

export interface PrWatcherDeps {
  gh: { available(): Promise<boolean>; prLookup(cwd: string, branch: string): Promise<PrLookup> };
  agents: { list(): AgentSummary[]; setPr(agentId: string, pr: AgentPrInfo | undefined): void };
  /** Only trusted projects run git or gh on their own (SEC-03). */
  trusted(projectId: string): boolean;
  /** False for a project without a git remote: gh can only fail there, so it is skipped quietly. */
  hasRemote?(projectId: string): Promise<boolean>;
  /** gh said "no git remotes found" for this project (the cache was stale). */
  noRemote?(projectId: string): void;
  /** Settings › Agents › Fetch interval, in minutes (0 = off: only window focus polls). */
  intervalMinutes(): number;
  isOnline?: () => boolean;
  onMerged(agent: AgentSummary, pr: AgentPrInfo): Promise<void>;
  /**
   * A merged or closed PR the agent did not know yet (found by branch name only): does it hold the
   * agent's branch? `gh pr view <branch>` also answers with an older agent's PR on a reused branch
   * name; such a PR is ignored (not stored, never archives). Absent: every PR found is trusted.
   */
  ownsPr?(agent: AgentSummary, pr: AgentPrInfo): Promise<boolean>;
  /**
   * A PR whose CI failed, before it is stored: sorts its failed checks (`checks.notRun`: jobs that never
   * ran or were cancelled by another job's failure). Errors keep the PR as gh reported it.
   */
  sortCi?(agent: AgentSummary, pr: AgentPrInfo): Promise<AgentPrInfo>;
  /** After each lookup that found a PR (open, draft, merged or closed). Errors are logged, never thrown. */
  onPr?(agent: AgentSummary, pr: AgentPrInfo): Promise<void>;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  now?: () => number;
}

/** gh's PrInfo → the summary's PR, or undefined when it lacks a number or URL. */
export function toAgentPr(pr: PrInfo | undefined, now: number): AgentPrInfo | undefined {
  if (!pr?.url || !pr.number || !/^https:\/\//.test(pr.url)) return undefined;
  const state = pr.state === 'open' || pr.state === 'draft' || pr.state === 'merged' || pr.state === 'closed' ? pr.state : undefined;
  if (!state) return undefined;
  const live = state === 'open' || state === 'draft';
  const checks = live ? pr.checks : undefined;
  return {
    number: pr.number,
    url: pr.url,
    state,
    ...(pr.mergeCommit ? { mergeCommit: pr.mergeCommit } : {}),
    ...(checks ? { checks: { ...checks, ...(checks.failing ? { failing: checks.failing.map((f) => ({ ...f })) } : {}) } } : {}),
    ...(live && pr.mergeable ? { mergeable: pr.mergeable } : {}),
    ...(pr.headSha && /^[0-9a-f]{7,64}$/.test(pr.headSha) ? { headSha: pr.headSha } : {}),
    ...(pr.baseBranch ? { baseBranch: pr.baseBranch } : {}),
    ...(live && pr.autoMerge ? { autoMerge: { on: pr.autoMerge.on, ...(pr.autoMerge.method ? { method: pr.autoMerge.method } : {}) } } : {}),
    checkedAt: now,
  };
}

export class PrWatcher {
  private running = false;
  private failures = 0;
  private nextAllowedAt = 0;
  private lastFocusAt = 0;
  private readonly discovered = new Set<string>();
  private readonly mergedHandled = new Set<string>();
  /** Agents whose branch was just pushed: CI checks may start soon (agent id → watch until). */
  private readonly expecting = new Map<string, number>();

  constructor(private readonly d: PrWatcherDeps) {}

  private now(): number {
    return (this.d.now ?? Date.now)();
  }

  /** Consecutive gh failures (tests, diagnostics). */
  get failureCount(): number {
    return this.failures;
  }

  get backoffUntil(): number {
    return this.nextAllowedAt;
  }

  /** `interval × 2^(n-1)`, at least a minute, at most MAX_BACKOFF_MS. */
  backoffMs(failures: number): number {
    const base = Math.max(MIN_INTERVAL_MS, this.d.intervalMinutes() * 60_000);
    return Math.min(MAX_BACKOFF_MS, base * 2 ** Math.max(0, failures - 1));
  }

  /** The agent's PR is known (opened from oIDE): no discovery lookup needed. */
  noteKnown(agentId: string): void {
    this.discovered.add(agentId);
  }

  /** The branch was just pushed to its PR: watch for CI checks for CHECKS_EXPECT_MS. */
  expectChecks(agentId: string): void {
    this.expecting.set(agentId, this.now() + CHECKS_EXPECT_MS);
  }

  /** An open or draft PR whose CI checks are still running, or expected to start after a push. */
  private checksRunning(a: AgentSummary): boolean {
    if (!a.pr || (a.pr.state !== 'open' && a.pr.state !== 'draft')) return false;
    if (a.pr.checks?.state === 'pending') return true;
    // oIDE asked GitHub to auto-merge: a push it did not make must be seen (and turned off) quickly.
    if (a.pr.state === 'open' && a.pr.autoMerge?.on && a.pr.autoMerge.byOide) return true;
    const until = this.expecting.get(a.id);
    if (until === undefined) return false;
    if (until > this.now() && !a.pr.checks) return true;
    this.expecting.delete(a.id);
    return false;
  }

  /** Some agent's PR has CI checks still running (the git service then polls every CHECKS_POLL_MS). */
  hasRunningChecks(): boolean {
    return this.d.agents.list().some((a) => this.checksRunning(a) && this.d.trusted(a.projectId));
  }

  private targets(reason: PollReason): AgentSummary[] {
    return this.d.agents.list().filter((a) => {
      if (!a.branch || !a.worktreePath || !this.d.trusted(a.projectId)) return false;
      if (reason === 'checks') return this.checksRunning(a);
      if (a.pr) return a.pr.state === 'open' || a.pr.state === 'draft';
      return !this.discovered.has(a.id) && DISCOVER.has(a.status);
    });
  }

  async poll(reason: PollReason): Promise<{ checked: number; skipped?: PollSkip }> {
    if (this.running) return { checked: 0, skipped: 'busy' };
    const now = this.now();
    if (this.d.isOnline && !this.d.isOnline()) return { checked: 0, skipped: 'offline' };
    if (now < this.nextAllowedAt) return { checked: 0, skipped: 'backoff' };
    if (reason === 'focus') {
      if (now - this.lastFocusAt < FOCUS_MIN_MS) return { checked: 0, skipped: 'throttled' };
      this.lastFocusAt = now;
    }
    let targets = this.targets(reason);
    if (!targets.length) return { checked: 0 };
    this.running = true;
    let checked = 0;
    try {
      if (this.d.hasRemote) {
        const remote = new Map<string, boolean>();
        for (const id of new Set(targets.map((a) => a.projectId))) remote.set(id, await this.d.hasRemote(id).catch(() => true));
        targets = targets.filter((a) => remote.get(a.projectId));
        if (!targets.length) return { checked: 0 };
      }
      if (!(await this.d.gh.available())) return { checked: 0, skipped: 'gh-unavailable' };
      const noRemote = new Set<string>();
      for (const a of targets) {
        if (noRemote.has(a.projectId)) continue;
        const r = await this.d.gh.prLookup(a.worktreePath!, a.branch!);
        if (r.unavailable) return { checked, skipped: 'gh-unavailable' };
        if (r.error && /no git remotes? found/i.test(r.error)) {
          // Local-only repo: nothing to look up, not a gh failure (no backoff, no warning).
          noRemote.add(a.projectId);
          this.d.noRemote?.(a.projectId);
          this.d.log?.debug('no git remote; skipping PR lookups for this project');
          continue;
        }
        if (r.error) {
          this.failures++;
          this.nextAllowedAt = this.now() + this.backoffMs(this.failures);
          this.d.log?.warn('gh pr lookup failed; backing off', { failures: this.failures, retryInMs: this.backoffMs(this.failures), error: r.error });
          return { checked };
        }
        checked++;
        this.discovered.add(a.id);
        let pr = toAgentPr(r.pr, this.now());
        if (!pr) continue;
        if ((pr.state === 'merged' || pr.state === 'closed') && a.pr?.number !== pr.number && this.d.ownsPr && !(await this.d.ownsPr(a, pr).catch(() => false))) {
          this.d.log?.warn("a finished PR on the agent's branch name does not hold its work (an older agent's branch name); ignored", { agent: a.id, pr: pr.number, state: pr.state });
          continue;
        }
        if (this.d.sortCi && pr.checks?.state === 'failure') {
          const gh = pr;
          pr = await this.d.sortCi(a, gh).catch((err: unknown) => {
            this.d.log?.warn('sorting the failed CI checks failed', a.id, err);
            return gh;
          });
        }
        this.d.agents.setPr(a.id, pr);
        if (pr.state === 'merged' && !this.mergedHandled.has(a.id)) {
          this.mergedHandled.add(a.id);
          await this.d.onMerged({ ...a, pr }, pr).catch((err) => this.d.log?.warn('archiving the agent of a merged PR failed', a.id, err));
        }
        if (this.d.onPr) await this.d.onPr({ ...a, pr }, pr).catch((err) => this.d.log?.warn('PR auto-fix failed', a.id, err));
      }
      this.failures = 0;
      return { checked };
    } finally {
      this.running = false;
    }
  }
}
