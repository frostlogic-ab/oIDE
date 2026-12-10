import { randomUUID } from 'node:crypto';
import { samePath } from '@oide/git';
import {
  LOCAL_LANDING_TICK_MS,
  type AgentStatus,
  type AgentSummary,
  type FlowLanding,
  type LocalLandingHold,
  type LocalLandingHoldDetail,
  type LocalLandingProjectStatus,
  type LocalLandingStatus,
  type LocalLandingStep,
  landingModeOf,
  localLandingHoldDetailText,
  localLandingHoldText,
  type Settings,
} from '@oide/protocol';
import { LandingClock, type LandingPhase } from './landing-clock.js';

/**
 * Local landing: a merge queue for Verified work (ADR 0038 amendment 2026-12-02, wiki verification.md).
 *
 * Per project whose Settings › Projects › How work lands is "Merge into main", oldest Verified first, one
 * agent at a time:
 *
 * 0. the project must declare checks, accepted on this computer ("checks pass" must mean something);
 *    a push the remote refused holds the queue until main is no longer ahead of its upstream;
 * 1. the main checkout must be on the agent's base branch with no local changes (with "and push": an
 *    upstream, not behind it, nothing unpushed); else the project's queue holds;
 * 2. the agent must still be exactly the verified work, need no person and have no card in Won't do;
 * 3. main's HEAD not in the branch yet: main is merged into the worktree, and the verification gate runs
 *    again at once on that merged tree; the queue waits. A failed check is a normal gate round (the
 *    failures go back to the agent) and the queue moves on to the next agent;
 * 4. main's HEAD in the branch and the gate Verified on it: merged into main the way the Merge button does
 *    (checked once more right before), then pushed with "and push".
 *
 * Every step fails closed: anything that cannot be checked means nothing is merged. Pause stops the next
 * step at once; a step already running finishes.
 *
 * A hold explains itself: the status names its files (`main_dirty`) or branch (`main_not_base`) and since
 * when; main.log gets one line when it starts, when its reason or files change and when it ends (never one a
 * tick); telemetry counts it once; after `HOLD_NOTIFY_MS` with Verified work waiting a person is told once.
 *
 * A fixer of a failing main (Fix main on its own, `fixesMain`) goes first in its project's queue; after each
 * merge `onMerged` lets main's state be looked at again at once.
 *
 * Conflicts (main into the branch, or rarely the branch into main) go to the agent on their own as a gated
 * round (`onConflicts`) when its work lands on its own (`landsOnItsOwn`: under Autopilot, or linked to a card on
 * a board with Autopilot on) or Keep branches current is on; the queue moves on, and the resolved, Verified-again
 * work is a new fingerprint the queue lands on a later pass. Else a person asks. A send held for a reason that
 * clears (a rate limit, the gate busy) is tried again by GitService's next keep-current round.
 *
 * Holds that need nobody's judgement clear on their own (2026-12-09):
 * - `main_behind` with "and push", the main checkout otherwise clean, on the base branch and not ahead (not
 *   diverged): main is fast-forwarded to its upstream (`git.fastForward`), at most once per upstream sha, then
 *   looked at again. Diverged, dirty or mid-merge keeps holding.
 * - Work skipped for a reason that clears (git refused a merge without conflicts, an index.lock, the gate did not
 *   start again with main merged in) is tried again when main's HEAD moves or after `RETRY_BACKOFF_MS`, at most
 *   `RETRY_MAX` tries per (agent, fingerprint); then it stays skipped and a person is told once. Conflicts, Needs a
 *   person and Won't do stay skipped until the work changes.
 *
 * Each landing says where its time went, from the agent's first Verified to its merge (`LandingClock`, `onLanded`).
 */

/** The agent's turn ended and nothing waits on the user. */
const SETTLED: ReadonlySet<AgentStatus> = new Set(['ready-for-review', 'done']);
const PAUSED_KEY = 'local-landing:paused';
export const LOCAL_MERGES_KEY = 'local-landing:merges';
const MERGES_MAX = 20;
/** Agents looked at in one evaluation of a project before it yields (each may be skipped). */
const STEPS_MAX = 20;

export type LocalLandingOutcome =
  | 'merged'
  | 'pushed'
  | 'push_failed'
  | 'checks_failed'
  | 'conflicts'
  | 'blocked_uncommitted'
  | 'failed'
  | 'reverted'
  | 'held'
  | 'fast_forwarded'
  | 'retried';

/** Tries per (agent, fingerprint) for work skipped for a reason that clears, the first one included. */
export const RETRY_MAX = 3;
/** Work skipped for a reason that clears is tried again after this long, or as soon as main's HEAD moves. */
export const RETRY_BACKOFF_MS = 15 * 60_000;

/**
 * Why the queue skips an agent's verified fingerprint. `tries` set: a reason that clears (tried again, up to
 * `RETRY_MAX` tries); unset: for good until the work changes (conflicts, Needs a person, Won't do).
 */
interface SkipRecord {
  fp: string;
  tries?: number;
  /** When the last try failed (or a retry started). */
  at?: number;
  /** Main's HEAD then: a new one makes the retry due. */
  head?: string;
}

/** A hold that has lasted this long with Verified work waiting is said once, as a warning (with Show changes). */
export const HOLD_NOTIFY_MS = 10 * 60_000;

/** A hold the queue is in (Pause aside, which a person chose and the status says on its own). */
type HoldReason = Exclude<LocalLandingHold, 'paused'>;
interface HoldRecord {
  reason: HoldReason;
  detail?: LocalLandingHoldDetail;
  since: number;
  /** The 10-minute warning was shown for this hold. */
  notified: boolean;
}

/** What a person does about a hold, in a few words (the warning's last sentence). */
function holdNextStep(reason: HoldReason): string {
  switch (reason) {
    case 'main_dirty':
      return 'Commit, stash or discard them, and the queue goes on.';
    case 'main_not_base':
      return 'Switch it back to the base branch, and the queue goes on.';
    case 'no_upstream':
      return 'Publish the branch, or turn "and push" off in Settings › Projects › How work lands.';
    case 'main_behind':
      return 'Pull, and the queue goes on.';
    case 'main_ahead':
      return 'Push main, and the queue goes on.';
    case 'no_checks':
      return 'Declare checks in .oide/checks.json and accept them, and the queue goes on.';
    case 'push_refused':
      return 'Push main yourself, or choose Pull request in Settings › Projects › How work lands.';
  }
}

/** A merge the queue made (the last 20, in `ui_state`): what Revert this merge may undo. */
export interface LocalMergeRecord {
  id: string;
  projectId: string;
  agentId: string;
  sha: string;
  pushed: boolean;
  at: number;
  reverted?: boolean;
}

export class LocalLandingError extends Error {
  constructor(
    message: string,
    readonly code: 'not_found' | 'forbidden' | 'conflict',
  ) {
    super(message);
    this.name = 'LocalLandingError';
  }
}

/** `ff`: `main_behind` and nothing else holds (clean, on the base branch, not ahead): a fast-forward to `sha` is safe. */
type MainCheck = { ok: true; head: string } | { ok: false; hold: LocalLandingHold; detail?: LocalLandingHoldDetail; ff?: { sha: string; upstream: string } };

export interface LocalLandingOptions {
  settings(): Settings;
  kv: { get<T>(key: string): T | undefined; set(key: string, value: unknown): void };
  project(id: string): { path: string; trusted: boolean; name?: string } | undefined;
  agents(): AgentSummary[];
  agent(id: string): AgentSummary | undefined;
  /** The fingerprint the agent was Verified on, while its worktree still matches it exactly (else undefined). */
  verified(agentId: string): Promise<string | undefined>;
  /** Paths that always need a person (ADR 0035); throwing counts as needing one. */
  needsPerson(agentId: string): Promise<boolean>;
  /** The agent's board card sits in a closed column (Won't do); throwing counts as closed. */
  cardClosed(agentId: string): Promise<boolean>;
  /**
   * The agent pushed its work to another branch's pull request (AgentPushedTo, GitService.notePushedTo): that PR
   * is where it lands, never main from here. Throwing counts as yes. Absent: only `pushedTo` on the summary counts.
   */
  pushedElsewhere?(agentId: string): Promise<boolean>;
  /** The project declares checks and they are accepted on this computer; throwing counts as no. */
  hasChecks(projectId: string): Promise<boolean>;
  /** The agent fixes a failing main: it goes first in the queue. */
  fixesMain?(agentId: string): boolean;
  /** Verified work was merged into main (then pushed, or not). */
  onMerged?(projectId: string, agentId: string): void;
  /**
   * The queue landed the agent's work (pushed too, with "and push"): how long it spent in each state since its
   * first Verified. `since`: when the merge began (its `merged` flow event is not older).
   */
  onLanded?(agentId: string, landing: FlowLanding, since: number): void;
  /**
   * Main and the agent's branch conflict: send the conflicts to the agent as a gated round
   * (VerificationService.conflictRound with Ask to resolve › keep-current). True when sent; false when the
   * gate is off, the account is rate-limited, the agent is not settled or is over its budget (a person then
   * asks it from Review). Asked only for work that lands on its own (`landsOnItsOwn`), agents under Autopilot,
   * or with Keep branches current on.
   */
  onConflicts?(agentId: string): Promise<boolean>;
  /** GitService.landsOnItsOwn: an Autopilot agent, or one linked to a card on a board with Autopilot on. */
  landsOnItsOwn?(a: AgentSummary): boolean;
  git: {
    mainCheck(projectId: string, base: string, push: boolean): Promise<MainCheck>;
    branchHas(agentId: string, sha: string): Promise<boolean>;
    /** A signature of the main checkout's local state of `files` (GitService.mainFilesState). */
    filesState(projectId: string, files: string[]): Promise<string>;
    mergeMainIn(agentId: string, base: string, sha: string): Promise<{ ok: boolean; conflicts: string[]; merged: boolean; error?: string }>;
    /**
     * GitService.mergeLocal without auto-stash; `beforeMerge` false throws (see `isChanged`). `blockedBy`: git
     * refused, the merge would overwrite these uncommitted files in the main checkout (nothing merged). */
    mergeIntoMain(agentId: string, beforeMerge: () => Promise<boolean>): Promise<{ ok: boolean; conflicts: string[]; sha?: string; blockedBy?: string[] }>;
    push(projectId: string): Promise<void>;
    /**
     * Fast-forward the main checkout to `sha`, its upstream as `mainCheck` named it (GitService.fastForwardMain,
     * which checks again first). True when it moved; false when something changed; throws when git refused.
     */
    fastForward?(projectId: string, base: string, sha: string): Promise<boolean>;
    /** The main checkout's HEAD (a retry is due once it moves); undefined when it cannot tell. */
    mainHead?(projectId: string): Promise<string | undefined>;
    revert(projectId: string, sha: string, push: boolean): Promise<{ sha: string; pushed: boolean }>;
  };
  /** Run the verification gate again now, on the merged tree (VerificationService.recheck). True when it runs. */
  reverify(agentId: string): Promise<boolean>;
  /** The verification gate is working on the agent (VerificationService.active). */
  gateActive(agentId: string): boolean;
  /** The error `mergeIntoMain` throws when `beforeMerge` said no (GitService's LandingChanged). */
  isChanged(err: unknown): boolean;
  emit(status: LocalLandingStatus): void;
  notify(n: { level: 'info' | 'warning'; message: string; agentId?: string; revert?: { mergeId: string }; showChanges?: { projectId: string } }): void;
  /** `held`: once per hold, with its reason and how many Verified agents wait (core buckets the count). */
  track(outcome: LocalLandingOutcome, extra?: { gated?: boolean; reason?: HoldReason; queued?: number }): void;
  log?: { debug(...a: unknown[]): void; info?(...a: unknown[]): void; warn(...a: unknown[]): void };
  now?: () => number;
  newId?: () => string;
  /** Safety-net interval (default LOCAL_LANDING_TICK_MS); 0 = none (tests). */
  tickMs?: number;
}

/** The branch an agent's work lands on: its base ref as a local branch name; undefined for a commit. */
export function baseBranchOf(a: Pick<AgentSummary, 'baseRef'>): string | undefined {
  const ref = a.baseRef?.replace(/^refs\/heads\//, '').replace(/^(refs\/remotes\/)?origin\//, '');
  if (!ref || /^[0-9a-f]{7,64}$/.test(ref)) return undefined;
  return ref;
}

const errText = (err: unknown) => ((err as Error)?.message || 'git gave no reason.').slice(0, 300);
/** Settings files oIDE saves to the main checkout (OideFilesWritten): uncommitted, they let the queue run. */
const OWN_SETTINGS_FILE = /(^|\/)\.oide\/(config|permissions|techniques)\.json$/;

const fileList = (files: string[]) => files.slice(0, 5).join(', ') + (files.length > 5 ? `, and ${files.length - 5} more` : '');

/** The warning when git refuses to merge a branch over files oIDE left uncommitted in the main checkout. */
export function blockedMessage(title: string, files: string[]): string {
  const has = files.length > 1 ? 'have' : 'has';
  return files.length > 0 && files.every((f) => OWN_SETTINGS_FILE.test(f))
    ? `${title} changes ${fileList(files)}, which ${has} settings oIDE saved and nobody committed yet. Commit them, then it lands.`
    : `${title} changes ${fileList(files)}, which ${has} changes in the project folder that nobody committed yet, so oIDE did not merge it. Commit them, then it lands.`;
}

export class LocalLandingService {
  private paused: boolean;
  /** Per project: the agent the queue works on, the step, and the fingerprint it was Verified on before main came in. */
  private readonly current = new Map<string, { agentId: string; step: LocalLandingStep; fromFp?: string }>();
  /** Per project: why its queue holds, since when, and whether a person was told. */
  private readonly holds = new Map<string, HoldRecord>();
  /** Projects whose last push the remote refused: the queue stops there until main is pushed (or push is off). */
  private readonly pushRefused = new Set<string>();
  private readonly busy = new Set<string>();
  private readonly again = new Set<string>();
  /** When each agent was first seen Verified (the queue's order). */
  private readonly firstSeen = new Map<string, number>();
  /** Where each agent's time goes between its first Verified and its merge. */
  private readonly clock = new LandingClock();
  /**
   * Per agent: the verified fingerprint the queue skipped, tried again once it changes; or, for a reason that clears
   * (a failed merge, the gate not starting again), once main's HEAD moves or after the backoff (`SkipRecord`).
   */
  private readonly skipped = new Map<string, SkipRecord>();
  /** Per project: main's HEAD as last seen (a skip for a reason that clears is due once it moves). */
  private readonly lastHead = new Map<string, string>();
  /** Per project: the upstream sha main was last fast-forwarded to (or tried): once per sha, never a loop. */
  private readonly ffTried = new Map<string, string>();
  /**
   * Per agent: git refused to merge its verified work over files oIDE left uncommitted in the main checkout
   * (blocked_uncommitted): those files and their local state then (`git.filesState`). Tried again once the work
   * or that state changes (a person committed, discarded or edited them, as the warning asks), which the agent's
   * own fingerprint never shows; other work landing changes neither, so the warning is said once.
   */
  private readonly blocked = new Map<string, { fp: string; files: string[]; state: string }>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private pokeQueued = false;
  private lastEmitted = '';
  private closed = false;
  private readonly inflight = new Set<Promise<unknown>>();

  constructor(private readonly o: LocalLandingOptions) {
    this.paused = o.kv.get<boolean>(PAUSED_KEY) === true;
  }

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  start(): void {
    const ms = this.o.tickMs ?? LOCAL_LANDING_TICK_MS;
    if (ms > 0 && !this.timer) {
      this.timer = setInterval(() => this.poke(), ms);
      (this.timer as { unref?: () => void }).unref?.();
    }
    this.poke();
  }

  async dispose(): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.inflight]);
  }

  /** Something changed (a summary, a gate end, a setting, a fetch): look again, soon, once. */
  poke(): void {
    if (this.closed || this.pokeQueued) return;
    this.pokeQueued = true;
    queueMicrotask(() => {
      this.pokeQueued = false;
      void this.evaluate();
    });
  }

  /** Evaluate every project now (tests await this). */
  async evaluate(): Promise<void> {
    if (this.closed) return;
    const on = new Set(this.projectsOn());
    for (const id of [...this.current.keys()]) if (!on.has(id)) this.current.delete(id);
    for (const id of [...this.holds.keys()]) if (!on.has(id)) this.unhold(id);
    for (const id of [...this.pushRefused]) if (!on.has(id)) this.pushRefused.delete(id);
    for (const id of [...this.lastHead.keys()]) if (!on.has(id)) this.lastHead.delete(id);
    for (const id of [...this.ffTried.keys()]) if (!on.has(id)) this.ffTried.delete(id);
    const live = new Set(this.o.agents().map((a) => a.id));
    for (const id of [...this.firstSeen.keys()]) if (!live.has(id)) this.firstSeen.delete(id);
    for (const id of [...this.skipped.keys()]) if (!live.has(id)) this.skipped.delete(id);
    for (const id of [...this.blocked.keys()]) if (!live.has(id)) this.blocked.delete(id);
    // The one being merged is archived before its push ends: its clock stays until it landed.
    const landing = new Set([...this.current.values()].map((c) => c.agentId));
    for (const id of this.clock.ids()) if (!live.has(id) && !landing.has(id)) this.clock.drop(id);
    await Promise.all([...on].map((id) => this.run(id)));
    this.emitIfChanged();
  }

  status(): LocalLandingStatus {
    return {
      paused: this.paused,
      projects: this.projectsOn().map((projectId): LocalLandingProjectStatus => {
        const cur = this.current.get(projectId);
        const queued = this.candidates(projectId)
          .filter((a) => a.id !== cur?.agentId)
          .map((a) => a.id)
          .slice(0, 100);
        const hold = this.paused ? undefined : this.holds.get(projectId);
        const holding = this.paused ? 'paused' : hold?.reason;
        return {
          projectId,
          push: this.cfg(projectId).push === true,
          ...(cur ? { current: { agentId: cur.agentId, step: cur.step } } : {}),
          queued,
          ...(holding ? { holding } : {}),
          ...(hold ? { holdingSince: hold.since } : {}),
          ...(hold?.detail ? { holdingDetail: hold.detail } : {}),
        };
      }),
    };
  }

  setPaused(paused: boolean): LocalLandingStatus {
    this.paused = paused;
    this.o.kv.set(PAUSED_KEY, paused);
    this.emitIfChanged();
    if (!paused) this.poke();
    return this.status();
  }

  /** The toast's Revert this merge. */
  async revert(mergeId: string): Promise<{ sha: string; pushed: boolean }> {
    const list = this.merges();
    const rec = list.find((m) => m.id === mergeId);
    if (!rec) throw new LocalLandingError('oIDE no longer knows that merge.', 'not_found');
    if (rec.reverted) throw new LocalLandingError('That merge was already reverted.', 'conflict');
    const p = this.o.project(rec.projectId);
    if (!p) throw new LocalLandingError('That project is no longer open.', 'not_found');
    if (!p.trusted) throw new LocalLandingError('oIDE does not run git for untrusted projects.', 'forbidden');
    const out = await this.o.git.revert(rec.projectId, rec.sha, rec.pushed);
    this.saveMerges(this.merges().map((m) => (m.id === mergeId ? { ...m, reverted: true } : m)));
    this.o.track('reverted');
    this.poke();
    return out;
  }

  // ---------------------------------------------------------------- the queue

  /** "Merge into main" is the project's landing mode, and "and push" as it is now. */
  private cfg(projectId: string): { on: boolean; push: boolean } {
    const s = this.o.settings();
    return { on: landingModeOf(s, projectId) === 'merge_main', push: s.agents.landing.localMerge[projectId]?.push === true };
  }

  private projectsOn(): string[] {
    const s = this.o.settings();
    return Object.entries(s.agents.landing.mode ?? {})
      .filter(([id, m]) => m === 'merge_main' && this.o.project(id)?.trusted === true)
      .map(([id]) => id);
  }

  /** Verified agents of the project that may enter the queue, oldest first. */
  private candidates(projectId: string, passed?: ReadonlySet<string>): AgentSummary[] {
    const p = this.o.project(projectId);
    if (!p) return [];
    const out: AgentSummary[] = [];
    for (const a of this.o.agents()) {
      const v = a.verification;
      if (a.projectId !== projectId || a.archived || !a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) continue;
      if (!SETTLED.has(a.status) || a.mergeConflict || a.prFix || a.pushedTo || v?.state !== 'verified' || !v.fingerprint) continue;
      const skip = this.skipped.get(a.id);
      if (!baseBranchOf(a) || (skip?.fp === v.fingerprint && !this.retryDue(projectId, skip)) || passed?.has(a.id)) continue;
      if (!this.firstSeen.has(a.id)) this.firstSeen.set(a.id, v.finishedAt ?? this.now);
      out.push(a);
    }
    const fix = (a: AgentSummary) => (this.o.fixesMain?.(a.id) ? 0 : 1);
    return out.sort((x, y) => fix(x) - fix(y) || this.firstSeen.get(x.id)! - this.firstSeen.get(y.id)! || x.id.localeCompare(y.id));
  }

  /** A skip for a reason that clears, with tries left, whose backoff ran out or whose main moved since. */
  private retryDue(projectId: string, s: SkipRecord): boolean {
    if (s.tries === undefined || s.tries >= RETRY_MAX) return false;
    if (this.now - (s.at ?? 0) >= RETRY_BACKOFF_MS) return true;
    const head = this.lastHead.get(projectId);
    return head !== undefined && s.head !== undefined && head !== s.head;
  }

  /** Skipped until the work changes (conflicts, Needs a person, Won't do). */
  private skipForGood(agentId: string, fp: string): void {
    this.skipped.set(agentId, { fp });
  }

  /**
   * Skipped for a reason that clears (`error`, one clause: what went wrong): tried again later, up to `RETRY_MAX`
   * tries per fingerprint; the last failure is counted and told once.
   */
  private skipToRetry(projectId: string, a: AgentSummary, fp: string, error: string): void {
    const prev = this.skipped.get(a.id);
    const tries = (prev?.fp === fp && prev.tries !== undefined ? prev.tries : 0) + 1;
    const head = this.lastHead.get(projectId);
    this.skipped.set(a.id, { fp, tries, at: this.now, ...(head ? { head } : {}) });
    if (tries < RETRY_MAX) {
      this.info('Landing will try again', { project: projectId, agent: a.id, tries, error });
      return;
    }
    this.o.track('failed');
    this.o.notify({ level: 'warning', message: `oIDE tried ${RETRY_MAX} times to land ${a.title} and stopped: ${error.replace(/[.\s]*$/, '.')} Merge it from Review.`, agentId: a.id });
  }

  private async run(projectId: string): Promise<void> {
    if (this.busy.has(projectId)) {
      this.again.add(projectId);
      return;
    }
    this.busy.add(projectId);
    const p = this.step(projectId).catch((err: unknown) => this.o.log?.warn('local landing: step failed', errText(err)));
    this.inflight.add(p);
    try {
      await p;
    } finally {
      this.inflight.delete(p);
      this.busy.delete(projectId);
      this.emitIfChanged();
      if (this.again.delete(projectId) && !this.closed) this.poke();
    }
  }

  private stillOn(projectId: string): boolean {
    return !this.closed && !this.paused && this.cfg(projectId).on === true && this.o.project(projectId)?.trusted === true;
  }

  private async step(projectId: string): Promise<void> {
    // Paused: the status says so; a hold already known stays as it is (and is not told) until Resume.
    if (!this.stillOn(projectId)) return;
    if (!this.followGate(projectId)) return;
    // Work waits to be tried again once main moves: look at main's HEAD (nothing else may move it into view).
    if (this.o.git.mainHead && [...this.skipped.values()].some((s) => s.tries !== undefined && s.tries < RETRY_MAX)) {
      const h = await this.o.git.mainHead(projectId).catch(() => undefined);
      if (h) this.lastHead.set(projectId, h);
    }
    const passed = new Set<string>();
    for (let i = 0; i < STEPS_MAX; i++) {
      if (!this.stillOn(projectId)) return;
      const a = this.candidates(projectId, passed)[0];
      if (!a) {
        this.unhold(projectId);
        return;
      }
      const base = baseBranchOf(a)!;
      const push = this.cfg(projectId).push === true;
      if (!(await this.o.hasChecks(projectId).catch(() => false))) {
        this.hold(projectId, 'no_checks');
        return;
      }
      if (!this.stillOn(projectId)) return;
      const main = await this.o.git.mainCheck(projectId, base, push).catch((): MainCheck => ({ ok: false, hold: 'main_dirty' }));
      if (!main.ok) {
        if (main.ff && (await this.fastForward(projectId, base, push, main.ff))) continue;
        if (this.pushRefused.has(projectId)) this.hold(projectId, 'push_refused');
        else this.hold(projectId, main.hold === 'paused' ? 'main_dirty' : main.hold, main.detail);
        return;
      }
      // Main is safe again (a person pushed it, or turned "and push" off): the refused push is behind us.
      this.pushRefused.delete(projectId);
      this.unhold(projectId);
      this.lastHead.set(projectId, main.head);
      // Refused over oIDE's uncommitted files, still as they were, for this same work: said once already, next one.
      const b = this.blocked.get(a.id);
      if (b && b.fp === a.verification?.fingerprint && (await this.o.git.filesState(projectId, b.files).catch(() => b.state)) === b.state) {
        passed.add(a.id);
        continue;
      }
      this.blocked.delete(a.id);
      const skip = this.skipped.get(a.id);
      if (skip && skip.fp === a.verification?.fingerprint && skip.tries !== undefined) {
        // A retry: not due again until main moves once more or the backoff runs out, whatever this try does.
        this.skipped.set(a.id, { ...skip, at: this.now, head: main.head });
        this.info('Landing tries again', { project: projectId, agent: a.id, tries: skip.tries });
        this.o.track('retried');
      }
      const done = await this.land(projectId, a, base, main.head, push, passed);
      if (done === 'wait') return;
    }
    this.again.add(projectId);
  }

  /**
   * Main is only behind its upstream (clean, on the base branch, not ahead): fast-forward it, once per upstream
   * sha. True when it moved (look again); false leaves the hold as it is.
   */
  private async fastForward(projectId: string, base: string, push: boolean, ff: { sha: string; upstream: string }): Promise<boolean> {
    if (!push || !this.o.git.fastForward || this.pushRefused.has(projectId) || this.ffTried.get(projectId) === ff.sha) return false;
    this.ffTried.set(projectId, ff.sha);
    let moved: boolean;
    try {
      moved = await this.o.git.fastForward(projectId, base, ff.sha);
    } catch (err) {
      this.o.log?.warn('local landing: fast-forward failed', errText(err));
      return false;
    }
    if (!moved) return false;
    this.info('Landing fast-forwarded main', { project: projectId, upstream: ff.upstream });
    this.o.track('fast_forwarded');
    this.o.notify({ level: 'info', message: `Pulled ${ff.upstream} into ${base} (fast-forward) so Verified work can land.` });
    return true;
  }

  /**
   * The current agent's gate on the merged tree. True when the queue may go on (no agent waits, or its gate
   * ended); false while the gate still runs.
   */
  private followGate(projectId: string): boolean {
    const cur = this.current.get(projectId);
    if (!cur) return true;
    if (cur.step !== 'checking') {
      // A step from an evaluation that did not finish (it threw): start over.
      this.current.delete(projectId);
      return true;
    }
    const a = this.o.agent(cur.agentId);
    const v = a?.verification;
    if (!a || a.archived) {
      this.current.delete(projectId);
      return true;
    }
    if (v?.state === 'checking' || v?.state === 'reviewing') return false;
    // The gate was asked to run but has not published its first step yet.
    if (v?.state === 'verified' && v.fingerprint === cur.fromFp && this.o.gateActive(a.id)) return false;
    this.current.delete(projectId);
    // Verified again on the merged tree: it is a candidate again (still the oldest).
    if (v?.state === 'verified' && v.fingerprint !== cur.fromFp) return true;
    if (v?.state === 'fixing' || v?.state === 'failed') {
      this.o.track('checks_failed');
      this.o.notify({
        level: 'info',
        message:
          v.state === 'fixing'
            ? `${a.title} did not pass its checks with main merged in, so oIDE did not merge it. It was sent back to fix them.`
            : `${a.title} did not pass its checks with main merged in, so oIDE did not merge it. Over to you.`,
        agentId: a.id,
      });
      return true;
    }
    if (v?.state === 'needs-person') return true;
    // Main fails the same checks (the gate's base comparison): nothing of the branch's to fix, nothing to merge yet.
    if (v?.state === 'base-failing') {
      this.o.track('checks_failed');
      this.o.notify({ level: 'info', message: `Main fails ${v.base?.failing.join(', ') || 'a check'} too, so oIDE did not merge ${a.title}. It waits until main passes.`, agentId: a.id });
      return true;
    }
    if (v?.state === 'checks-missing') {
      this.o.track('checks_failed');
      this.o.notify({ level: 'info', message: `${a.title}'s checks did not run with main merged in, so oIDE did not merge it. Over to you.`, agentId: a.id });
      return true;
    }
    // The gate did not run (or stepped aside): nothing says the merged tree is good. Tried again later.
    if (v?.state === 'verified' && v.fingerprint) {
      this.skipToRetry(projectId, a, v.fingerprint, 'its checks did not run again with main merged in');
      return true;
    }
    this.o.track('failed');
    this.o.notify({ level: 'warning', message: `oIDE could not check ${a.title} again with main merged in, so it did not merge it. Merge it yourself from Review.`, agentId: a.id });
    return true;
  }

  /** One agent: keep its branch current (then wait for the gate), or merge it into main (and push). */
  private async land(projectId: string, a: AgentSummary, base: string, head: string, push: boolean, passed: Set<string>): Promise<'wait' | 'next'> {
    let fp = await this.o.verified(a.id).catch(() => undefined);
    const vfp = a.verification?.fingerprint;
    // Changed since verified: the gate's own re-verify looks at it; not this round.
    if (!fp || fp !== vfp) {
      // A retry after the gate did not start again with main merged in: an earlier main is in the branch (so the
      // worktree is no longer the verified one) and the gate has yet to look at it. Main as it is now is merged in
      // (when it moved since) and the gate asked again; every way this ends counts a try or waits for the gate.
      const skip = this.skipped.get(a.id);
      if (!fp && vfp && skip?.fp === vfp && skip.tries !== undefined && this.stillOn(projectId)) {
        if (!(await this.o.git.branchHas(a.id, head))) {
          const r = await this.updateBranch(projectId, a, base, head, vfp);
          if (r !== 'current') return r;
        }
        if ((await this.o.verified(a.id).catch(() => undefined)) !== vfp) return this.recheck(projectId, a, base, vfp);
        // The worktree is the verified tree again: land it as any other.
        fp = vfp;
      } else {
        passed.add(a.id);
        return 'next';
      }
    }
    if (await this.o.needsPerson(a.id).catch(() => true)) {
      this.skipForGood(a.id, fp);
      return 'next';
    }
    if (await this.o.cardClosed(a.id).catch(() => true)) {
      this.skipForGood(a.id, fp);
      return 'next';
    }
    // Pushed to a PR opened before it (asked to fix that one): the summary may not say so yet.
    if (this.o.pushedElsewhere && (await this.o.pushedElsewhere(a.id).catch(() => true))) {
      this.skipForGood(a.id, fp);
      return 'next';
    }
    if (!this.stillOn(projectId)) return 'wait';
    if (!(await this.o.git.branchHas(a.id, head))) {
      const r = await this.updateBranch(projectId, a, base, head, fp);
      if (r !== 'current') return r;
      // Main was already in the branch after all, or merging it changed nothing: merge it.
    }
    return this.mergeIntoMain(projectId, a, base, head, push, fp, passed);
  }

  /**
   * Merge main (`head`) into the agent's branch, then have the gate check that tree (`'wait'`). `'next'`: it did not
   * merge (conflicts, or an error tried again later); `'current'`: main was already in the branch, or merging it left
   * the verified tree as it was.
   */
  private async updateBranch(projectId: string, a: AgentSummary, base: string, head: string, fp: string): Promise<'wait' | 'next' | 'current'> {
    this.current.set(projectId, { agentId: a.id, step: 'updating', fromFp: fp });
    this.emitIfChanged();
    const r = await this.o.git.mergeMainIn(a.id, base, head).catch((err: unknown) => ({ ok: false, conflicts: [] as string[], merged: false, error: errText(err) }));
    if (!r.ok) {
      this.current.delete(projectId);
      if (!r.conflicts.length) {
        // An error rather than conflicts (an index.lock, a file Windows held): tried again later.
        this.skipToRetry(projectId, a, fp, `git could not merge ${base} into its branch: ${r.error ?? 'git gave no reason.'}`);
        return 'next';
      }
      this.skipForGood(a.id, fp);
      if (await this.sendConflicts(a, `${base} conflicts with ${a.title}'s branch (${fileList(r.conflicts)})`)) return 'next';
      this.o.track('conflicts', { gated: false });
      this.o.notify({
        level: 'warning',
        message: `${base} conflicts with ${a.title}'s branch (${fileList(r.conflicts)}), so oIDE did not merge it. Nothing was changed. Ask it to resolve the conflicts from Review.`,
        agentId: a.id,
      });
      return 'next';
    }
    // Main brought only what the branch already had (the same edit on both sides): the merge commit left the
    // worktree's tree as it was, so the tree the gate verified is the merged tree. Nothing new to check; merge it.
    // (The gate would see the same fingerprint, publish nothing new, and the queue could not tell it ran.)
    if (r.merged && (await this.o.verified(a.id).catch(() => undefined)) !== fp) return this.recheck(projectId, a, base, fp);
    this.current.delete(projectId);
    return 'current';
  }

  /** Main was merged into the branch: the gate runs again on that tree, and the queue waits for it. */
  private async recheck(projectId: string, a: AgentSummary, base: string, fp: string): Promise<'wait' | 'next'> {
    this.current.set(projectId, { agentId: a.id, step: 'checking', fromFp: fp });
    this.emitIfChanged();
    if (await this.o.reverify(a.id).catch(() => false)) return 'wait';
    this.clock.notChecked(a.id);
    this.current.delete(projectId);
    // The gate did not start again (busy, rate-limited): tried again later. The merge of main stays in the
    // branch, so the next try asks the gate again.
    this.skipToRetry(projectId, a, fp, `its checks did not start again with ${base} merged in`);
    return 'next';
  }

  private async mergeIntoMain(projectId: string, a: AgentSummary, base: string, head: string, push: boolean, fp: string, passed: Set<string>): Promise<'next'> {
    this.current.set(projectId, { agentId: a.id, step: 'merging' });
    this.emitIfChanged();
    const mergingSince = this.now;
    let res: { ok: boolean; conflicts: string[]; sha?: string; blockedBy?: string[] };
    try {
      res = await this.o.git.mergeIntoMain(a.id, async () => {
        // Right before the merge: still exactly the work the gate verified on main as it is now.
        if (this.closed || this.cfg(projectId).on !== true) return false;
        if ((await this.o.verified(a.id).catch(() => undefined)) !== fp) return false;
        const now = await this.o.git.mainCheck(projectId, base, push).catch((): MainCheck => ({ ok: false, hold: 'main_dirty' }));
        if (!now.ok || now.head !== head) return false;
        return this.o.git.branchHas(a.id, head);
      });
    } catch (err) {
      this.current.delete(projectId);
      if (this.o.isChanged(err)) {
        passed.add(a.id);
        return 'next';
      }
      // Git refused for a reason that clears (an index.lock, EBUSY): tried again later.
      this.skipToRetry(projectId, a, fp, `git could not merge it into ${base}: ${errText(err)}`);
      return 'next';
    }
    if (!res.ok || !res.sha) {
      this.current.delete(projectId);
      if (!res.conflicts.length && res.blockedBy?.length) {
        // The branch changes a file oIDE left uncommitted in the main checkout (settings it saved, an artifact):
        // git refused, nothing was merged. Only this agent waits, until its work or those files change (a person
        // committed them, as the warning asks); the queue moves on.
        this.blocked.set(a.id, { fp, files: res.blockedBy, state: await this.o.git.filesState(projectId, res.blockedBy).catch(() => '') });
        passed.add(a.id);
        this.o.track('blocked_uncommitted');
        this.o.notify({ level: 'warning', message: blockedMessage(a.title, res.blockedBy), agentId: a.id });
        return 'next';
      }
      if (!res.conflicts.length) {
        this.skipToRetry(projectId, a, fp, `git did not merge it into ${base}`);
        return 'next';
      }
      this.skipForGood(a.id, fp);
      if (await this.sendConflicts(a, `${a.title} conflicts with ${base} (${fileList(res.conflicts)})`)) return 'next';
      this.o.track('conflicts', { gated: false });
      this.o.notify({ level: 'warning', message: `${a.title} conflicts with ${base} (${fileList(res.conflicts)}), so oIDE did not merge it. Nothing was changed.`, agentId: a.id });
      return 'next';
    }
    this.skipped.delete(a.id);
    // Main moved: work waiting to be tried again once it does is due now.
    this.lastHead.set(projectId, res.sha);
    const rec: LocalMergeRecord = { id: (this.o.newId ?? randomUUID)(), projectId, agentId: a.id, sha: res.sha, pushed: false, at: this.now };
    this.saveMerges([...this.merges(), rec]);
    this.o.log?.debug('local landing: merged verified work', { agent: a.id });
    let pushError: string | undefined;
    // "And push" as it is now (a person may have turned it off meanwhile).
    if (this.cfg(projectId).push === true) {
      this.current.set(projectId, { agentId: a.id, step: 'pushing' });
      this.emitIfChanged();
      try {
        await this.o.git.push(projectId);
        rec.pushed = true;
        this.saveMerges(this.merges().map((m) => (m.id === rec.id ? rec : m)));
      } catch (err) {
        pushError = errText(err);
        // A refused push (a protected branch, no rights) stops this project's queue: said once, here.
        this.pushRefused.add(projectId);
        this.hold(projectId, 'push_refused');
      }
    }
    const landing = this.clock.finish(a.id, this.now);
    this.firstSeen.delete(a.id);
    this.current.delete(projectId);
    try {
      if (landing) this.o.onLanded?.(a.id, landing, mergingSince);
    } catch {}
    this.o.track(pushError ? 'push_failed' : rec.pushed ? 'pushed' : 'merged');
    try {
      this.o.onMerged?.(projectId, a.id);
    } catch {}
    this.o.notify({
      level: pushError ? 'warning' : 'info',
      message: pushError
        ? `Merged ${a.title} into ${base}, but the push was refused: ${pushError.replace(/[.\s]*$/, '.')} oIDE stopped merging into ${base} for this project until it is pushed. If ${base} is protected, choose Pull request in Settings › Projects › How work lands.`
        : `Merged ${a.title} into ${base}${rec.pushed ? ' and pushed it' : ''} (verified).`,
      agentId: a.id,
      revert: { mergeId: rec.id },
    });
    return 'next';
  }

  /**
   * Conflicts the agent may resolve on its own (its work lands on its own, Autopilot, or Keep branches current
   * on): sent as a gated round. True when sent (said and counted here); false leaves the person's Ask to resolve.
   */
  private async sendConflicts(a: AgentSummary, what: string): Promise<boolean> {
    if (!this.o.onConflicts || this.closed) return false;
    const now = this.o.agent(a.id) ?? a;
    if (!now.autopilot && this.o.settings().agents.landing.keepCurrent !== true && !this.o.landsOnItsOwn?.(now)) return false;
    if (!SETTLED.has(now.status)) return false;
    if (!(await this.o.onConflicts(a.id).catch(() => false))) return false;
    this.o.track('conflicts', { gated: true });
    this.o.notify({ level: 'info', message: `${what}. ${a.title} is resolving it.`, agentId: a.id });
    return true;
  }

  // ---------------------------------------------------------------- holds

  /**
   * The project's queue holds (called on every evaluation that finds it held). main.log gets a line only when
   * the hold starts or its reason or files change; telemetry counts it once; the warning shows once, after
   * `HOLD_NOTIFY_MS` with at least one agent waiting.
   */
  private hold(projectId: string, reason: HoldReason, detail?: LocalLandingHoldDetail): void {
    const d = detail && (detail.files?.length || detail.branch) ? detail : undefined;
    const queued = this.candidates(projectId).length;
    const prev = this.holds.get(projectId);
    const line = { project: projectId, reason, ...(d?.files ? { files: d.files, ...(d.more ? { more: d.more } : {}) } : {}), ...(d?.branch ? { branch: d.branch } : {}), queued };
    if (!prev) {
      this.holds.set(projectId, { reason, ...(d ? { detail: d } : {}), since: this.now, notified: false });
      this.info(`Landing hold started: ${localLandingHoldText(reason)}`, line);
      this.o.track('held', { reason, queued });
    } else if (prev.reason !== reason || JSON.stringify(prev.detail ?? null) !== JSON.stringify(d ?? null)) {
      const { detail: _old, ...rest } = prev;
      this.holds.set(projectId, { ...rest, reason, ...(d ? { detail: d } : {}) });
      this.info(`Landing hold goes on: ${localLandingHoldText(reason)}`, { ...line, was: prev.reason });
    }
    const rec = this.holds.get(projectId)!;
    if (rec.notified || queued === 0 || this.now - rec.since < HOLD_NOTIFY_MS) return;
    rec.notified = true;
    const name = this.o.project(projectId)?.name;
    this.o.notify({
      level: 'warning',
      message: `Landing holds${name ? ` in ${name}` : ''}: ${localLandingHoldDetailText(reason, d)}. ${queued} Verified ${queued === 1 ? 'agent waits' : 'agents wait'}. ${holdNextStep(reason)}`,
      ...(reason !== 'no_checks' ? { showChanges: { projectId } } : {}),
    });
  }

  /** The project's queue no longer holds (or its landing is off): one line in main.log. */
  private unhold(projectId: string): void {
    const prev = this.holds.get(projectId);
    if (!prev) return;
    this.holds.delete(projectId);
    this.info('Landing hold ended', { project: projectId, reason: prev.reason, after_ms: Math.max(0, this.now - prev.since) });
  }

  private info(msg: string, data: Record<string, unknown>): void {
    const log = this.o.log;
    (log?.info ?? log?.debug)?.call(log, msg, data);
  }

  // ---------------------------------------------------------------- state

  private merges(): LocalMergeRecord[] {
    const raw = this.o.kv.get<unknown>(LOCAL_MERGES_KEY);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (m): m is LocalMergeRecord =>
          !!m &&
          typeof m === 'object' &&
          typeof (m as LocalMergeRecord).id === 'string' &&
          typeof (m as LocalMergeRecord).projectId === 'string' &&
          typeof (m as LocalMergeRecord).sha === 'string' &&
          /^[0-9a-f]{40,64}$/.test((m as LocalMergeRecord).sha),
      )
      .slice(-MERGES_MAX);
  }

  private saveMerges(list: LocalMergeRecord[]): void {
    this.o.kv.set(LOCAL_MERGES_KEY, list.slice(-MERGES_MAX));
  }

  /** Every agent's clock follows the state it is in now (called wherever that can have changed). */
  private tickClocks(): void {
    const now = this.now;
    const queued = new Set(this.projectsOn().flatMap((id) => this.candidates(id).map((a) => a.id)));
    const steps = new Map([...this.current.values()].map((c) => [c.agentId, c.step]));
    for (const id of new Set([...queued, ...steps.keys(), ...this.clock.ids()])) {
      const step = steps.get(id);
      const a = this.o.agent(id);
      const phase = step ? { state: step } : a && this.idlePhase(a, queued.has(id));
      if (phase) this.clock.enter(id, phase, now, this.firstSeen.get(id));
    }
  }

  /** Where an agent is while the queue does not work on it; `queued`: it is in the queue. */
  private idlePhase(a: AgentSummary, queued: boolean): LandingPhase {
    const v = a.verification;
    // Paused, or the project's landing turned off meanwhile: a person stopped it.
    const off = !this.cfg(a.projectId).on || this.o.project(a.projectId)?.trusted !== true;
    if (off ? v?.state === 'verified' : queued && this.paused) return { state: 'holding', hold: 'paused' };
    if (queued) {
      const hold = this.holds.get(a.projectId)?.reason ?? (this.blocked.get(a.id)?.fp === v?.fingerprint ? 'main_dirty' : undefined);
      return hold ? { state: 'holding', hold } : { state: 'waiting' };
    }
    // The gate on its own: after a fix, or Keep branches current merged main in.
    if (SETTLED.has(a.status) && (v?.state === 'checking' || v?.state === 'reviewing')) return { state: 'checking' };
    return { state: 'out' };
  }

  private emitIfChanged(): void {
    if (this.closed) return;
    this.tickClocks();
    const st = this.status();
    const key = JSON.stringify(st);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.o.emit(st);
  }
}
