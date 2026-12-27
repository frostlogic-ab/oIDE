import { randomUUID } from 'node:crypto';
import { isMissingIdentity, samePath } from '@oide/git';
import {
  LOCAL_LANDING_ERROR_MAX,
  LOCAL_LANDING_TICK_MS,
  type AgentStatus,
  type AgentSummary,
  type FlowLanding,
  type LocalLandingHold,
  type LocalLandingHoldDetail,
  type LocalLandingBehindWhy,
  type LocalLandingCheckoutBehind,
  type LocalLandingProjectStatus,
  type LocalLandingRetry,
  type LocalLandingStatus,
  type LocalLandingStep,
  type LocalLandingStopped,
  landingBatchOf,
  landingModeOf,
  localLandingHoldActions,
  localLandingHoldDetailText,
  localLandingHoldFix,
  localLandingBehindText,
  type Settings,
} from '@oide/protocol';
import { LandingClock, type LandingPhase } from './landing-clock.js';
import { sourceText, type CheckedTreeSource } from './checked-trees.js';
import type { LandingCheckResult } from './landing-checks.js';

/**
 * Local landing: a merge queue for Verified work (ADR 0038 amendments 2026-12-02 and 2026-12-10, wiki verification.md).
 *
 * Per project whose Settings › Projects › How work lands is "Merge into main", oldest Verified first, one
 * agent at a time:
 *
 * 0. the project must declare checks, accepted on this computer ("checks pass" must mean something);
 * 1. the landing target (`mainCheck`): with "and push" `<remote>/<base>` as last fetched (no remote: `no_upstream`),
 *    else the local `<base>` (held when it does not exist, or while an operation is in progress where it is checked out). The project
 *    folder is not on the landing path: its local changes, branch or commits hold nothing;
 * 2. the agent must still be exactly the verified work, need no person and have no card in Won't do;
 * 3. the target not in the branch yet: it is merged into the worktree, and the verification gate runs again at
 *    once on that merged tree; the queue waits. A failed check is a normal gate round (the failures go back to the
 *    agent) and the queue moves on to the next agent;
 * 4. the target in the branch and the gate Verified on it: the merge commit is built with git from the verified
 *    tree (`land`, GitService.landCommit: `commit-tree <branch>^{tree} -p <target> -p <branch>`, checked once more
 *    right before) and the target advanced as a fast-forward: pushed with "and push" (the remote moved meanwhile:
 *    fetched, and treated as main moving: back to step 3), else the local branch. A checkout of `<base>` follows
 *    with `git merge --ff-only`, best effort: with push on, refused, it stays behind and the status says so once;
 *    with push off, refused over local changes, only that agent is skipped (`blocked_uncommitted`).
 *
 * Every step fails closed: anything that cannot be checked means nothing is merged. Pause stops the next
 * step at once; a step already running finishes.
 *
 * A hold explains itself: the status names its cause (`holdingDetail`) and since when; main.log gets one line when it
 * starts, when its reason or files change and when it ends (never one a tick); telemetry counts it once; after
 * `HOLD_NOTIFY_MS` with Verified work waiting a person is told once.
 *
 * A fixer of a failing main (Fix main on its own, `fixesMain`) goes first in its project's queue; after each
 * merge `onMerged` lets main's state be looked at again at once. It does not wait behind another agent's re-check
 * (step 3): while the queue waits on one, a Verified fixer lands at once (`passFixer`); that re-check is then stale (the
 * target moved), and the agent is merged with the new target and checked again on a later pass. Ordinary work waits.
 *
 * A wait on a re-check shows too: the status names the agent and since when (`current.since`), main.log gets one line
 * when it starts and one when it ends, and after `HOLD_NOTIFY_MS` with other Verified work waiting a person is told
 * once. The gate's run for it goes first in ChecksService's queue (`rechecking`).
 *
 * Conflicts (the target into the branch) go to the agent on their own as a gated round (`onConflicts`) when its work
 * lands on its own (`landsOnItsOwn`: under Autopilot, or linked to a card on a board with Autopilot on) or Keep
 * branches current is on; the queue moves on, and the resolved, Verified-again work is a new fingerprint the queue
 * lands on a later pass. Else a person asks. A send held for a reason that clears (a rate limit, the gate busy) is
 * tried again by GitService's next keep-current round.
 *
 * Git without a name and email cannot make the merge commit: the project holds (`no_identity`) before anything is
 * merged, and when git says so in the middle of a step (`identityFailed`). That is no failed try: the work stays queued.
 *
 * Work skipped for a reason that clears (git refused for another reason than conflicts, an index.lock, the gate did
 * not start again with the target merged in) is tried again when the target moves or after `RETRY_BACKOFF_MS`, at
 * most `RETRY_MAX` tries per (agent, fingerprint); then it stays skipped and a person is told once. The status names it
 * from the first failure on (`retrying`, then `stopped`), with the last error. Conflicts, Needs a person and Won't do
 * stay skipped until the work changes (conflicts a person must send to the agent are `stopped` too). So Verified work
 * that may land is always in one of: `current` or `batch`, `queued`, `retrying`, `stopped`.
 *
 * **Batches** (ADR 0038 amendment 2026-12-11, `o.batch`; Settings › Check up to N Verified changes together): with two
 * or more candidates, steps 3 and 4 run once for several. Each candidate, oldest first, is merged onto the one before
 * with no checkout (`stackForBatch`; one that conflicts is left out), and the project's checks run once on the last
 * commit, in the project's landing worktree (landing-checks.ts). They pass: every member is looked at again and the
 * target advances once to that commit; each member has its own merge commit, record and toast. They fail, or give no
 * answer: nothing lands, and each member goes one at a time (`oneByOne`) until its work changes, so its own gate round
 * finds what broke. While the check runs the queue waits, its members are landing (`inBatch`), and a member that is no
 * longer eligible, or a target that moved, cancels it at once; the next pass builds a new one. Paused, the check
 * finishes but nothing is advanced. A fixer of a failing main is never in a batch, nor is work a gate batch found to
 * fail only together with other work (`landsAlone`).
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
  | 'retried'
  | 'checkout_followed'
  | 'checkout_behind'
  | 'remote_moved'
  | 'fixer_passed'
  | 'push_retried';

/** Tries per (agent, fingerprint) for work skipped for a reason that clears, the first one included. */
export const RETRY_MAX = 3;
/** Work skipped for a reason that clears is tried again after this long, or as soon as main's HEAD moves. */
export const RETRY_BACKOFF_MS = 15 * 60_000;
/**
 * Git has an identity when asked, yet a step failed for want of one: not tried again sooner than this (under the
 * queue's tick, so the next one does), whatever wakes the queue meanwhile.
 */
export const IDENTITY_RETRY_MS = LOCAL_LANDING_TICK_MS / 2;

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
  /** What went wrong the last time, shortened for the status. */
  error?: string;
  /** Its retry met a missing git identity, which is no try: still due. */
  due?: boolean;
  /** For good, over conflicts a person has to send to the agent (`error` names them). */
  conflicts?: boolean;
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
      return 'Once that is done, the queue goes on.';
    case 'main_not_base':
      return 'Create that branch here, and the queue goes on.';
    case 'no_upstream':
      return 'Publish the branch, or turn "and push" off in Settings › Projects › How work lands.';
    case 'main_behind':
      return 'Pull, and the queue goes on.';
    case 'main_ahead':
      return 'Push main, and the queue goes on.';
    case 'no_checks':
      return 'Declare checks in .oide/checks.json and accept them, and the queue goes on.';
    case 'push_refused':
      return 'Choose Pull request in Settings › Projects › How work lands, or Try again on the board or in Review once the remote accepts the push.';
    case 'no_identity': {
      const fix = localLandingHoldFix(reason)!;
      return `${fix.text} ${fix.commands.join(' and ')}`;
    }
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
  /** The branch it landed on (records from before 2026-12-10 lack it: reverted in the project folder). */
  base?: string;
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

/** The landing target: its commit and name (`origin/main`, `main`), or why the project's queue holds. */
type MainCheck = { ok: true; head: string; ref?: string } | { ok: false; hold: HoldReason; detail?: LocalLandingHoldDetail };

/** Push on: how the checkout of the base branch followed a landing (GitService.CheckoutFollow). */
export type CheckoutFollow = { followed: true } | { followed: false; behind: number; why: LocalLandingBehindWhy };

/**
 * `land` (GitService.landCommit): landed as `sha`; or nothing landed: `moved` (the target is no longer the one
 * checked: the remote moved, or a person committed), `blocked` (push off: git refused to fast-forward the checkout of
 * the base branch over these uncommitted files), `push_refused` (git's reason).
 */
export type LandResult =
  | { ok: true; sha: string; pushed: boolean; checkout?: CheckoutFollow }
  | { ok: false; reason: 'moved' }
  | { ok: false; reason: 'blocked'; blockedBy: string[] }
  | { ok: false; reason: 'push_refused'; error: string };

/** One agent of a batch: the fingerprint it was Verified on, its pinned branch commit and its merge commit. */
export interface LandingBatchMember {
  agentId: string;
  fp: string;
  pinned: string;
  sha: string;
}

/** What checking several Verified changes together needs (ADR 0038, Batches). */
export interface LandingBatchDeps {
  /** Git is new enough to merge with no checkout (`GitService.canBatch`). */
  supported(projectId: string): Promise<boolean>;
  /** Merge the agent's branch onto `onto` with no checkout (GitService.stackForBatch); `still` false throws. */
  stack(agentId: string, o: { onto: string; still: () => Promise<boolean> }): Promise<{ ok: true; pinned: string; sha: string } | { ok: false; conflicts: string[] }>;
  /** Run the project's checks once on `sha` (LandingChecksService.check). */
  check(projectId: string, sha: string, signal: AbortSignal): Promise<LandingCheckResult>;
  /**
   * The tree of `sha` already passed the project's accepted checks (a gate batch's or a landing batch's answer,
   * LandingChecksService.passedBefore): the batch lands without running them again. Absent: always run.
   */
  passedBefore?(projectId: string, sha: string): Promise<{ source: CheckedTreeSource } | undefined>;
  /** Advance the target to the last member's commit (GitService.landBatch); `beforeMerge` false throws. */
  land(
    projectId: string,
    o: { base: string; push: boolean; target: string; members: readonly LandingBatchMember[]; beforeMerge: () => Promise<boolean> },
  ): Promise<{ ok: true; pushed: boolean; checkout?: CheckoutFollow } | Exclude<LandResult, { ok: true }>>;
  /** The projects that may check batches now: the landing worktree of any other goes. */
  retain(projectIds: ReadonlySet<string>): void;
  /** `reused`: the batch's answer was one kept for its tree (`passedBefore`); its checks did not run. */
  track(e: { outcome: LandingBatchOutcome; size: number; checkMs: number; reused: boolean }): void;
}
export type LandingBatchOutcome = 'landed' | 'failed' | 'abandoned' | 'remote_moved';

/** What a project's queue works on now. */
interface Current {
  agentId: string;
  step: LocalLandingStep;
  /** The fingerprint it was Verified on before the target came in. */
  fromFp?: string;
  /** Step `checking`: when the gate was asked to check it again with the target merged in. */
  since?: number;
  /** The wait on that re-check was said in main.log (its end is said once too). */
  waitSaid?: boolean;
  /** A person was told the queue waits on it (after `HOLD_NOTIFY_MS` with other Verified work waiting). */
  notified?: boolean;
}

/** A batch being checked, or landed. */
interface Batch {
  base: string;
  push: boolean;
  /** The landing target the chain was built on. */
  target: string;
  members: Array<LandingBatchMember & { a: AgentSummary }>;
  step: 'batch-checking' | 'merging' | 'pushing';
  ctrl: AbortController;
  startedAt: number;
  /** Set once the checks answered. */
  result?: LandingCheckResult;
  checkMs?: number;
  /** The answer was one kept for this tree (`passedBefore`): no check ran. */
  reused?: CheckedTreeSource;
}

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
  /**
   * This verified work passes its checks alone but failed them together with other submissions (a gate batch,
   * ADR 0050): it lands one at a time, never in a landing batch.
   */
  landsAlone?(a: AgentSummary, fingerprint: string): boolean;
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
    /** The landing target (GitService.landingTarget): its commit, or why the queue holds. */
    mainCheck(projectId: string, base: string, push: boolean): Promise<MainCheck>;
    branchHas(agentId: string, sha: string): Promise<boolean>;
    /** A signature of the main checkout's local state of `files` (GitService.mainFilesState). */
    filesState(projectId: string, files: string[]): Promise<string>;
    /** Merge the target (`sha`, named `ref`) into the agent's worktree (GitService.mergeMainIntoBranch). */
    mergeMainIn(agentId: string, base: string, sha: string, ref?: string): Promise<{ ok: boolean; conflicts: string[]; merged: boolean; error?: string }>;
    /**
     * Land the verified branch on `target` with no checkout (GitService.landCommit); `beforeMerge` false throws (see
     * `isChanged`).
     */
    land(agentId: string, o: { base: string; push: boolean; target: string; beforeMerge: () => Promise<boolean> }): Promise<LandResult>;
    /** Git has no name and email for this project's merge commits (GitService.identityMissing). Absent: never asked. */
    identityMissing?(projectId: string): Promise<boolean>;
    /** The landing target's commit (a retry is due once it moves); undefined when it cannot tell. */
    targetHead?(projectId: string, base: string, push: boolean): Promise<string | undefined>;
    /** Push on: how many commits of `sha` the project folder's checkout of `base` lacks (0: caught up, or not on it). */
    checkoutBehind?(projectId: string, base: string, sha: string): Promise<number>;
    revert(projectId: string, sha: string, push: boolean, base?: string): Promise<{ sha: string; pushed: boolean }>;
  };
  /** Check several Verified changes together (absent: always one at a time). */
  batch?: LandingBatchDeps;
  /** Run the verification gate again now, on the merged tree (VerificationService.recheck). True when it runs. */
  reverify(agentId: string): Promise<boolean>;
  /** The verification gate is working on the agent (VerificationService.active). */
  gateActive(agentId: string): boolean;
  /** The error `land` throws when `beforeMerge` said no (GitService's LandingChanged). */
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
/** An error as the status shows it, in a few words: "index.lock exists", never git's advice or its command. */
export function shortLandingError(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  const lock = /Unable to create '?[^']*?([^'/\\]+\.lock)'?: File exists/i.exec(text);
  if (lock) return `${lock[1]} exists`.slice(0, LOCAL_LANDING_ERROR_MAX);
  const bare = text
    .replace(/^git [\w-]+ failed: /, '')
    .replace(/^(?:fatal|error): /, '')
    .replace(/[.\s]+$/, '');
  if (!bare) return 'git gave no reason';
  return bare.length > LOCAL_LANDING_ERROR_MAX ? `${bare.slice(0, LOCAL_LANDING_ERROR_MAX - 1)}…` : bare;
}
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
  private readonly current = new Map<string, Current>();
  /** Per project: why its queue holds, since when, and whether a person was told. */
  private readonly holds = new Map<string, HoldRecord>();
  /**
   * Projects whose last push the remote refused (nothing landed), with the target then: the queue stops there until
   * the remote's branch moves, push is turned off, or a person tries again (`retryPush`) or resumes landing.
   */
  private readonly pushRefused = new Map<string, string>();
  /** Push on: the project folder's checkout of the base branch stayed behind a landing (said once, in the status). */
  private readonly behind = new Map<string, LocalLandingCheckoutBehind & { sha: string }>();
  /** Projects where a step failed for want of a git identity though git has one when asked, and when (`identityFailed`). */
  private readonly identityFailedAt = new Map<string, number>();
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
  /** Per project: the landing target as last seen (a skip for a reason that clears is due once it moves). */
  private readonly lastHead = new Map<string, string>();
  /**
   * Per agent: git refused to merge its verified work over files oIDE left uncommitted in the main checkout
   * (blocked_uncommitted): those files and their local state then (`git.filesState`). Tried again once the work
   * or that state changes (a person committed, discarded or edited them, as the warning asks), which the agent's
   * own fingerprint never shows; other work landing changes neither, so the warning is said once.
   */
  private readonly blocked = new Map<string, { fp: string; files: string[]; state: string }>();
  /** Per project: the batch being checked or landed. */
  private readonly batches = new Map<string, Batch>();
  /** Per project: the agents a batch is being built from right now. */
  private readonly building = new Map<string, Set<string>>();
  /**
   * Per agent: the verified fingerprint that lands one at a time: its batch did not pass, it conflicts with the others,
   * or the queue already had the gate check it with main merged in. It may join a batch again once its work changes.
   */
  private readonly oneByOne = new Map<string, string>();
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
    for (const b of this.batches.values()) b.ctrl.abort();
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
    for (const [id, c] of [...this.current]) if (!on.has(id)) this.endCurrent(id, c, 'landing_off');
    // One being landed right now looks at the settings itself, right before the target moves.
    for (const [id, b] of [...this.batches]) if (!on.has(id) && b.step === 'batch-checking') this.dropBatch(id, b, 'abandoned');
    this.o.batch?.retain(new Set([...on].filter((id) => landingBatchOf(this.o.settings(), id) > 1)));
    for (const id of [...this.holds.keys()]) if (!on.has(id)) this.unhold(id);
    for (const id of [...this.pushRefused.keys()]) if (!on.has(id)) this.pushRefused.delete(id);
    for (const id of [...this.lastHead.keys()]) if (!on.has(id)) this.lastHead.delete(id);
    for (const id of [...this.identityFailedAt.keys()]) if (!on.has(id)) this.identityFailedAt.delete(id);
    for (const id of [...this.behind.keys()]) if (!on.has(id) || this.cfg(id).push !== true) this.behind.delete(id);
    const live = new Set(this.o.agents().map((a) => a.id));
    for (const id of [...this.firstSeen.keys()]) if (!live.has(id)) this.firstSeen.delete(id);
    for (const id of [...this.skipped.keys()]) if (!live.has(id)) this.skipped.delete(id);
    for (const id of [...this.blocked.keys()]) if (!live.has(id)) this.blocked.delete(id);
    for (const id of [...this.oneByOne.keys()]) if (!live.has(id)) this.oneByOne.delete(id);
    // The one being merged is archived before its push ends: its clock stays until it landed.
    const landing = new Set([...[...this.current.values()].map((c) => c.agentId), ...[...this.batches.values()].flatMap((b) => b.members.map((m) => m.agentId))]);
    for (const id of this.clock.ids()) if (!live.has(id) && !landing.has(id)) this.clock.drop(id);
    await Promise.all([...on].map((id) => this.run(id)));
    this.emitIfChanged();
  }

  status(): LocalLandingStatus {
    return {
      paused: this.paused,
      projects: this.projectsOn().map((projectId): LocalLandingProjectStatus => {
        const batch = this.batches.get(projectId);
        const together = batch?.members.map((m) => m.agentId);
        const cur: Pick<Current, 'agentId' | 'step' | 'since'> | undefined = batch ? { agentId: batch.members[0]!.agentId, step: batch.step } : this.current.get(projectId);
        const queued = this.candidates(projectId)
          .filter((a) => a.id !== cur?.agentId && !together?.includes(a.id))
          .map((a) => a.id)
          .slice(0, 100);
        const { retrying, stopped } = this.notQueued(projectId, new Set([...(cur ? [cur.agentId] : []), ...(together ?? [])]));
        const hold = this.paused ? undefined : this.holds.get(projectId);
        const holding = this.paused ? 'paused' : hold?.reason;
        const behind = this.behind.get(projectId);
        return {
          projectId,
          push: this.cfg(projectId).push === true,
          ...(cur ? { current: { agentId: cur.agentId, step: cur.step, ...(cur.step === 'checking' && cur.since !== undefined ? { since: cur.since } : {}) } } : {}),
          ...(together ? { batch: together } : {}),
          queued,
          ...(retrying.length ? { retrying: retrying.slice(0, 100) } : {}),
          ...(stopped.length ? { stopped: stopped.slice(0, 100) } : {}),
          ...(holding ? { holding } : {}),
          ...(hold ? { holdingSince: hold.since } : {}),
          ...(hold?.detail ? { holdingDetail: hold.detail } : {}),
          ...(behind ? { checkoutBehind: { branch: behind.branch, commits: behind.commits, why: behind.why } } : {}),
        };
      }),
    };
  }

  /**
   * The queue waits on the gate checking this agent again with the target merged in: its gate run goes first in the
   * checks queue (ChecksService.goesFirst).
   */
  rechecking(agentId: string): boolean {
    for (const c of this.current.values()) if (c.agentId === agentId && c.step === 'checking') return true;
    return false;
  }

  setPaused(paused: boolean): LocalLandingStatus {
    this.paused = paused;
    this.o.kv.set(PAUSED_KEY, paused);
    // Resume tries a refused push again (a person fixed the remote's rules, or wants to see it once more).
    if (!paused) this.pushRefused.clear();
    this.emitIfChanged();
    if (!paused) this.poke();
    return this.status();
  }

  /**
   * Try again after the remote refused a push, for this project only: its queue runs once more. Refused again, the
   * queue holds again on the same target (`refusedPush`), so one click is one push. No refused push: nothing to do.
   */
  retryPush(projectId: string): LocalLandingStatus {
    if (this.stillOn(projectId) && this.pushRefused.delete(projectId)) {
      this.o.track('push_retried');
      void this.run(projectId);
    }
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
    const out = await this.o.git.revert(rec.projectId, rec.sha, rec.pushed, rec.base);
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

  /** The agent is Verified work at rest, in a worktree of its own, that oIDE is doing nothing else with. */
  private mayEnter(a: AgentSummary): boolean {
    const p = this.o.project(a.projectId);
    const v = a.verification;
    if (!p || a.archived || !a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) return false;
    return SETTLED.has(a.status) && !a.mergeConflict && !a.prFix && !a.pushedTo && v?.state === 'verified' && !!v.fingerprint && !!baseBranchOf(a);
  }

  /** Verified agents of the project that may enter the queue, oldest first. */
  private candidates(projectId: string, passed?: ReadonlySet<string>): AgentSummary[] {
    const out: AgentSummary[] = [];
    for (const a of this.o.agents()) {
      if (a.projectId !== projectId || !this.mayEnter(a) || passed?.has(a.id)) continue;
      const v = a.verification!;
      const skip = this.skipped.get(a.id);
      if (skip && skip.fp === v.fingerprint && !this.retryDue(projectId, skip)) continue;
      if (!this.firstSeen.has(a.id)) this.firstSeen.set(a.id, v.finishedAt ?? this.now);
      out.push(a);
    }
    const fix = (a: AgentSummary) => (this.o.fixesMain?.(a.id) ? 0 : 1);
    return out.sort((x, y) => fix(x) - fix(y) || this.firstSeen.get(x.id)! - this.firstSeen.get(y.id)! || x.id.localeCompare(y.id));
  }

  /** Verified work that may land but is out of the queue, and why: it waits for its next try, or the queue stopped. */
  private notQueued(projectId: string, working: ReadonlySet<string>): { retrying: LocalLandingRetry[]; stopped: LocalLandingStopped[] } {
    const retrying: LocalLandingRetry[] = [];
    const stopped: LocalLandingStopped[] = [];
    for (const a of this.o.agents()) {
      if (a.projectId !== projectId || working.has(a.id) || !this.mayEnter(a)) continue;
      const s = this.skipped.get(a.id);
      if (!s || s.fp !== a.verification!.fingerprint) continue;
      const error = s.error ?? 'git gave no reason';
      if (s.conflicts) stopped.push({ agentId: a.id, why: 'conflicts', error });
      else if (s.tries === undefined) continue;
      else if (s.tries >= RETRY_MAX) stopped.push({ agentId: a.id, why: 'tries', error, tries: s.tries });
      else if (!this.retryDue(projectId, s)) retrying.push({ agentId: a.id, error, tries: s.tries, maxTries: RETRY_MAX, nextAt: (s.at ?? 0) + RETRY_BACKOFF_MS });
    }
    return { retrying, stopped };
  }

  /** A skip for a reason that clears, with tries left, whose backoff ran out or whose main moved since. */
  private retryDue(projectId: string, s: SkipRecord): boolean {
    if (s.tries === undefined || s.tries >= RETRY_MAX) return false;
    if (s.due || this.now - (s.at ?? 0) >= RETRY_BACKOFF_MS) return true;
    const head = this.lastHead.get(projectId);
    return head !== undefined && s.head !== undefined && head !== s.head;
  }

  /** Skipped until the work changes (conflicts, Needs a person, Won't do). */
  private skipForGood(agentId: string, fp: string): void {
    this.skipped.set(agentId, { fp });
  }

  /**
   * Skipped for a reason that clears (`error`, one clause: what went wrong; `cause`: git's own words in it, for the
   * status): tried again later, up to `RETRY_MAX` tries per fingerprint; the last failure is counted and told once.
   */
  private skipToRetry(projectId: string, a: AgentSummary, fp: string, error: string, cause = error): void {
    const prev = this.skipped.get(a.id);
    const tries = (prev?.fp === fp && prev.tries !== undefined ? prev.tries : 0) + 1;
    const head = this.lastHead.get(projectId);
    this.skipped.set(a.id, { fp, tries, at: this.now, ...(head ? { head } : {}), error: shortLandingError(cause) });
    if (tries < RETRY_MAX) {
      this.info('Landing will try again', { project: projectId, agent: a.id, tries, error });
      return;
    }
    this.o.track('failed');
    this.o.notify({ level: 'warning', message: `oIDE tried ${RETRY_MAX} times to land ${a.title} and stopped: ${error.replace(/[.\s]*$/, '.')} Merge it from Review.`, agentId: a.id });
  }

  /**
   * A step failed because git has no name and email to commit with: the project holds, as when git is asked before
   * (`step`). It is no try: work that was on a retry is still due, and everything stays queued.
   */
  private identityFailed(projectId: string, agentId?: string): void {
    this.identityFailedAt.set(projectId, this.now);
    const s = agentId === undefined ? undefined : this.skipped.get(agentId);
    if (s?.tries !== undefined) this.skipped.set(agentId!, { ...s, due: true });
    this.hold(projectId, 'no_identity');
  }

  /**
   * Git cannot commit in this project now: it has no identity when asked, or a step said so moments ago
   * (`IDENTITY_RETRY_MS`; it failed though git has one when asked).
   */
  private async noIdentity(projectId: string): Promise<boolean> {
    if (await this.o.git.identityMissing?.(projectId).catch(() => false)) {
      // Asking says it by itself: once git has one, landing goes on at once.
      this.identityFailedAt.delete(projectId);
      return true;
    }
    const at = this.identityFailedAt.get(projectId);
    return at !== undefined && this.now - at < IDENTITY_RETRY_MS;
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
    // Paused too: a batch whose member changed is cancelled at once; nothing is advanced.
    if (this.batches.has(projectId) && !(await this.followBatch(projectId))) return;
    // Paused: the status says so; a hold already known stays as it is (and is not told) until Resume.
    if (!this.stillOn(projectId)) return;
    if (!this.followGate(projectId)) {
      // A fixer of a failing main does not wait behind another agent's re-check.
      await this.passFixer(projectId);
      return;
    }
    // Work waits to be tried again once the target moves: look at it (nothing else may move it into view).
    const waiting = this.o.git.targetHead ? this.o.agents().find((a) => a.projectId === projectId && this.retryPending(a.id)) : undefined;
    const waitBase = waiting && baseBranchOf(waiting);
    if (waitBase && this.o.git.targetHead) {
      const h = await this.o.git.targetHead(projectId, waitBase, this.cfg(projectId).push === true).catch(() => undefined);
      if (h) this.lastHead.set(projectId, h);
    }
    if (this.behind.has(projectId)) await this.lookAtBehind(projectId);
    const passed = new Set<string>();
    let identity = false;
    for (let i = 0; i < STEPS_MAX; i++) {
      if (!this.stillOn(projectId)) return;
      const a = this.candidates(projectId, passed)[0];
      if (!a) {
        this.identityFailedAt.delete(projectId);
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
      const main = await this.o.git.mainCheck(projectId, base, push).catch((err: unknown) => {
        // Git could not tell (a lock, a spawn error): nothing lands this pass, and no hold is claimed for a reason it
        // did not see; a hold already known stays as it is. The next look (an event, or the tick) asks again.
        this.o.log?.warn('local landing: could not look at the landing target', errText(err));
        return undefined;
      });
      if (!main) return;
      if (!main.ok) {
        this.hold(projectId, main.hold, main.detail);
        return;
      }
      // A refused push holds until the remote's branch moves (or push is off, or a person tried again or resumed landing).
      const refused = this.pushRefused.get(projectId);
      if (refused !== undefined) {
        if (push && refused === main.head) {
          this.hold(projectId, 'push_refused');
          return;
        }
        this.pushRefused.delete(projectId);
      }
      // Before anything is merged, and before a batch is built; asked once a pass (a step that fails says so itself).
      if (!identity && (await this.noIdentity(projectId))) {
        this.hold(projectId, 'no_identity');
        return;
      }
      identity = true;
      if (!this.stillOn(projectId)) return;
      // A step failed for want of an identity git says it has: the hold ends once one works (`identityWorked`).
      const trying = this.identityFailedAt.delete(projectId) && this.holds.get(projectId)?.reason === 'no_identity';
      if (!trying) this.unhold(projectId);
      this.lastHead.set(projectId, main.head);
      // Refused over oIDE's uncommitted files, still as they were, for this same work: said once already, next one.
      const b = this.blocked.get(a.id);
      if (b && b.fp === a.verification?.fingerprint && (await this.o.git.filesState(projectId, b.files).catch(() => b.state)) === b.state) {
        passed.add(a.id);
        continue;
      }
      this.blocked.delete(a.id);
      if (this.o.batch && this.batchable(a, base)) {
        if (await this.startBatch(this.o.batch, projectId, base, main.head, push, passed)) return this.identityWorked(projectId);
        if (!this.stillOn(projectId)) return;
      }
      this.noteRetry(projectId, a, main.head);
      const done = await this.land(projectId, a, base, main.head, main.ref ?? base, push, passed);
      if (done === 'wait') return this.identityWorked(projectId);
    }
    this.again.add(projectId);
  }

  /** The step that was tried again under a `no_identity` hold went ahead: the hold is over (unless it failed so again). */
  private identityWorked(projectId: string): void {
    if (this.holds.get(projectId)?.reason === 'no_identity' && !this.identityFailedAt.has(projectId) && this.stillOn(projectId)) this.unhold(projectId);
  }

  /** A retry: not due again until main moves once more or the backoff runs out, whatever this try does. */
  private noteRetry(projectId: string, a: AgentSummary, head: string): void {
    const skip = this.skipped.get(a.id);
    if (!skip || skip.fp !== a.verification?.fingerprint || skip.tries === undefined) return;
    const { due, ...rest } = skip;
    this.skipped.set(a.id, { ...rest, at: this.now, head });
    // Counted when it first became due: the missing identity it met was no try.
    if (due) return;
    this.info('Landing tries again', { project: projectId, agent: a.id, tries: skip.tries });
    this.o.track('retried');
  }

  /**
   * The queue waits on another agent's re-check: a Verified fixer of a failing main of the project lands now (the usual
   * target checks and `mayLand`), or is merged with the target and checked itself. The re-check it passed is stale once
   * the target moved; the queue goes on waiting for it (ordinary work keeps its order), unless the fixer's own re-check
   * took its place, and that agent is merged with the new target and checked again on a later pass (`land`: the target
   * must be in the branch).
   */
  private async passFixer(projectId: string): Promise<void> {
    const cur = this.current.get(projectId);
    if (!cur || cur.step !== 'checking' || !this.o.fixesMain) return;
    const f = this.candidates(projectId).find((a) => a.id !== cur.agentId && this.o.fixesMain!(a.id));
    if (!f) return;
    const base = baseBranchOf(f)!;
    const push = this.cfg(projectId).push === true;
    if (!(await this.o.hasChecks(projectId).catch(() => false)) || !this.stillOn(projectId)) return;
    // A hold is the next ordinary pass's to say: here nothing lands unless the target is fine.
    const main = await this.o.git.mainCheck(projectId, base, push).catch(() => undefined);
    if (!main?.ok || !this.stillOn(projectId) || this.current.get(projectId) !== cur) return;
    if (push && this.pushRefused.get(projectId) === main.head) return;
    const b = this.blocked.get(f.id);
    if (b && b.fp === f.verification?.fingerprint) return;
    if ((await this.noIdentity(projectId)) || !this.stillOn(projectId) || this.current.get(projectId) !== cur) return;
    this.identityFailedAt.delete(projectId);
    this.current.delete(projectId);
    this.lastHead.set(projectId, main.head);
    this.noteRetry(projectId, f, main.head);
    try {
      const done = await this.land(projectId, f, base, main.head, main.ref ?? base, push, new Set());
      // Said and counted only when it went ahead: it landed, or the gate checks it with the target merged in. Turned
      // away (its worktree changed since it was Verified, conflicts...), nothing is said, however often that is looked at.
      if (done === 'landed' || (done === 'wait' && this.current.get(projectId)?.agentId === f.id)) {
        this.info(done === 'landed' ? 'Landing: a fixer of main went ahead of a re-check and landed' : 'Landing: a fixer of main went ahead of a re-check; it is checked with main merged in', { project: projectId, agent: f.id, waits_on: cur.agentId });
        this.o.track('fixer_passed');
      }
    } finally {
      const now = this.current.get(projectId);
      // The fixer landed, or did not and waits on nothing: the wait on the other agent's re-check goes on.
      if (!now) this.current.set(projectId, cur);
      // The fixer's own re-check: the queue waits on that one now.
      else if (now.agentId !== cur.agentId) this.endCurrent(projectId, cur, 'fixer_went_ahead', false);
      this.identityWorked(projectId);
    }
  }

  /**
   * The queue no longer waits on `c` (`why`: how that wait ended, for main.log); `drop` false: it was replaced already.
   * A wait on a re-check that was said to start is said to end, once.
   */
  private endCurrent(projectId: string, c: Current, why: string, drop = true): void {
    if (drop && this.current.get(projectId) === c) this.current.delete(projectId);
    if (!c.waitSaid) return;
    c.waitSaid = false;
    this.info('Landing re-check wait ended', { project: projectId, agent: c.agentId, ended: why, after_ms: Math.max(0, this.now - (c.since ?? this.now)) });
  }

  /**
   * The queue still waits on `c`'s re-check: after `HOLD_NOTIFY_MS` with other Verified work waiting, a person is told
   * once, as for a hold.
   */
  private waitGoesOn(projectId: string, c: Current, title: string): void {
    if (c.notified || c.since === undefined || this.now - c.since < HOLD_NOTIFY_MS) return;
    const queued = this.candidates(projectId).filter((a) => a.id !== c.agentId).length;
    if (queued === 0) return;
    c.notified = true;
    const name = this.o.project(projectId)?.name;
    const min = Math.floor((this.now - c.since) / 60_000);
    this.o.notify({
      level: 'warning',
      message: `Landing waits${name ? ` in ${name}` : ''}: ${title} is being checked again with main merged in, for ${min} min now. ${queued} Verified ${queued === 1 ? 'agent waits' : 'agents wait'} behind it. Its checks wait for the machine; they go first once it has room.`,
      agentId: c.agentId,
    });
  }

  /** Work skipped for a reason that clears, with tries left. */
  private retryPending(agentId: string): boolean {
    const s = this.skipped.get(agentId);
    return s?.tries !== undefined && s.tries < RETRY_MAX;
  }

  /** Push on: the project folder's checkout said to be behind looked at again; caught up (pulled), the note goes. */
  private async lookAtBehind(projectId: string): Promise<void> {
    const b = this.behind.get(projectId);
    if (!b || !this.o.git.checkoutBehind) return;
    const n = await this.o.git.checkoutBehind(projectId, b.branch, b.sha).catch(() => b.commits);
    if (n === 0) this.behind.delete(projectId);
    else if (n !== b.commits) this.behind.set(projectId, { ...b, commits: n });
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
      this.endCurrent(projectId, cur, 'gone');
      return true;
    }
    // The gate is checking it, or was asked to run but has not published its first step yet.
    if (v?.state === 'checking' || v?.state === 'reviewing' || (v?.state === 'verified' && v.fingerprint === cur.fromFp && this.o.gateActive(a.id))) {
      this.waitGoesOn(projectId, cur, a.title);
      return false;
    }
    this.endCurrent(projectId, cur, v?.state ?? 'none');
    // Verified again on the merged tree: it is a candidate again (still the oldest).
    if (v?.state === 'verified' && v.fingerprint !== cur.fromFp) {
      // Checked with main merged in on its own already: it lands on its own.
      if (v.fingerprint) this.oneByOne.set(a.id, v.fingerprint);
      return true;
    }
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

  /** Nothing keeps the verified work off main: a path that needs a person, a closed card, another pull request. Else skipped until it changes. */
  private async mayLand(a: AgentSummary, fp: string): Promise<boolean> {
    // Pushed to a PR opened before it (asked to fix that one): the summary may not say so yet.
    const no =
      (await this.o.needsPerson(a.id).catch(() => true)) ||
      (await this.o.cardClosed(a.id).catch(() => true)) ||
      (this.o.pushedElsewhere ? await this.o.pushedElsewhere(a.id).catch(() => true) : false);
    if (no) this.skipForGood(a.id, fp);
    return !no;
  }

  /**
   * One agent: keep its branch current (then wait for the gate), or land it on the target (`ref` at `head`). `landed`:
   * it was merged (the queue goes on to the next one, as with `next`).
   */
  private async land(projectId: string, a: AgentSummary, base: string, head: string, ref: string, push: boolean, passed: Set<string>): Promise<'wait' | 'next' | 'landed'> {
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
          const r = await this.updateBranch(projectId, a, base, head, ref, vfp);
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
    if (!(await this.mayLand(a, fp))) return 'next';
    if (!this.stillOn(projectId)) return 'wait';
    if (!(await this.o.git.branchHas(a.id, head))) {
      const r = await this.updateBranch(projectId, a, base, head, ref, fp);
      if (r !== 'current') return r;
      // The target was already in the branch after all, or merging it changed nothing: land it.
    }
    return this.landOnTarget(projectId, a, base, head, push, fp, passed);
  }

  /**
   * Merge main (`head`) into the agent's branch, then have the gate check that tree (`'wait'`). `'next'`: it did not
   * merge (conflicts, or an error tried again later); `'current'`: main was already in the branch, or merging it left
   * the verified tree as it was.
   */
  private async updateBranch(projectId: string, a: AgentSummary, base: string, head: string, ref: string, fp: string): Promise<'wait' | 'next' | 'current'> {
    this.current.set(projectId, { agentId: a.id, step: 'updating', fromFp: fp });
    this.emitIfChanged();
    const r = await this.o.git.mergeMainIn(a.id, base, head, ref).catch((err: unknown) => ({ ok: false, conflicts: [] as string[], merged: false, error: errText(err), noIdentity: isMissingIdentity(err) }));
    if (!r.ok) {
      if (!r.conflicts.length) {
        this.current.delete(projectId);
        if (('noIdentity' in r && r.noIdentity) || (r.error && isMissingIdentity(r.error))) {
          this.identityFailed(projectId, a.id);
          return 'wait';
        }
        // An error rather than conflicts (an index.lock, a file Windows held): tried again later.
        this.skipToRetry(projectId, a, fp, `git could not merge ${base} into its branch: ${r.error ?? 'git gave no reason.'}`, r.error);
        return 'next';
      }
      this.skipForGood(a.id, fp);
      // Still the queue's current agent while they are sent: then the agent works on them, else the status says it stopped.
      const sent = await this.sendConflicts(a, `${base} conflicts with ${a.title}'s branch (${fileList(r.conflicts)})`);
      this.current.delete(projectId);
      if (sent) return 'next';
      this.skipped.set(a.id, { fp, conflicts: true, error: shortLandingError(`${base} conflicts with its branch (${fileList(r.conflicts)})`) });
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
    const cur: Current = { agentId: a.id, step: 'checking', fromFp: fp, since: this.now };
    this.current.set(projectId, cur);
    this.emitIfChanged();
    if (await this.o.reverify(a.id).catch(() => false)) {
      cur.waitSaid = true;
      this.info('Landing waits on a re-check with main merged in', { project: projectId, agent: a.id, queued: this.candidates(projectId).filter((x) => x.id !== a.id).length });
      return 'wait';
    }
    this.clock.notChecked(a.id);
    this.current.delete(projectId);
    // The gate did not start again (busy, rate-limited): tried again later. The merge of main stays in the
    // branch, so the next try asks the gate again.
    this.skipToRetry(projectId, a, fp, `its checks did not start again with ${base} merged in`);
    return 'next';
  }

  /**
   * Land the verified work on the target (`head`) with no checkout: the merge commit built from the verified tree,
   * the target advanced as a fast-forward (pushed with "and push"), the checkout of `base` following.
   */
  private async landOnTarget(projectId: string, a: AgentSummary, base: string, head: string, push: boolean, fp: string, passed: Set<string>): Promise<'wait' | 'next' | 'landed'> {
    this.current.set(projectId, { agentId: a.id, step: 'merging' });
    this.emitIfChanged();
    const mergingSince = this.now;
    // "And push" as it is now (a person may have turned it off meanwhile): the target is the one checked for it.
    let res: LandResult;
    try {
      res = await this.o.git.land(a.id, {
        base,
        push,
        target: head,
        beforeMerge: async () => {
          // Right before the commit: still exactly the work the gate verified on the target as it is now.
          if (this.closed || this.cfg(projectId).on !== true || this.cfg(projectId).push !== push) return false;
          if ((await this.o.verified(a.id).catch(() => undefined)) !== fp) return false;
          const now = await this.o.git.mainCheck(projectId, base, push).catch(() => undefined);
          if (!now?.ok || now.head !== head) return false;
          if (push) {
            this.current.set(projectId, { agentId: a.id, step: 'pushing' });
            this.emitIfChanged();
          }
          return this.o.git.branchHas(a.id, head);
        },
      });
    } catch (err) {
      this.current.delete(projectId);
      if (this.o.isChanged(err)) {
        passed.add(a.id);
        return 'next';
      }
      if (isMissingIdentity(err)) {
        this.identityFailed(projectId, a.id);
        return 'wait';
      }
      // Git refused for a reason that clears (an index.lock, EBUSY): tried again later.
      this.skipToRetry(projectId, a, fp, `git could not merge it into ${base}: ${errText(err)}`, errText(err));
      return 'next';
    }
    this.current.delete(projectId);
    if (!res.ok) {
      if (res.reason === 'moved') {
        // The target moved since it was checked (another clone pushed, a person committed): nothing landed. It is
        // main moving: the next look merges the new target into the branch and the gate checks it again.
        this.info('Landing target moved; merging it in first', { project: projectId, agent: a.id });
        if (push) this.o.track('remote_moved');
        return 'next';
      }
      if (res.reason === 'blocked') {
        // Push off: the checkout of the base branch has uncommitted changes to files this work changes, and git
        // refused to fast-forward over them: nothing landed. Only this agent waits, until its work or those files
        // change (a person committed them, as the warning asks); the queue moves on.
        this.blocked.set(a.id, { fp, files: res.blockedBy, state: await this.o.git.filesState(projectId, res.blockedBy).catch(() => '') });
        passed.add(a.id);
        this.o.track('blocked_uncommitted');
        this.o.notify({ level: 'warning', message: blockedMessage(a.title, res.blockedBy), agentId: a.id });
        return 'next';
      }
      this.refusedPush(projectId, base, head, a.title, res.error, a.id);
      return 'next';
    }
    if (push && res.checkout) this.noteCheckout(projectId, base, res.sha, res.checkout);
    this.noteLanded(projectId, a, base, res.sha, res.pushed, mergingSince);
    return 'landed';
  }

  /** A refused push (a protected branch, no rights): nothing landed, and this project's queue stops, said once here. */
  private refusedPush(projectId: string, base: string, head: string, what: string, error: string, agentId: string): void {
    this.pushRefused.set(projectId, head);
    this.hold(projectId, 'push_refused');
    this.o.track('push_failed');
    this.o.notify({
      level: 'warning',
      message: `oIDE did not land ${what}: the push to ${base} was refused: ${error.replace(/[.\s]*$/, '.')} Nothing was merged. oIDE stopped landing on ${base} for this project; choose Try again on the board or in Review once the remote accepts the push. If ${base} is protected, choose Pull request in Settings › Projects › How work lands.`,
      agentId,
    });
  }

  /** The agent's work landed as merge commit `sha`: its record (Revert this merge), its times and its toast. */
  private noteLanded(projectId: string, a: AgentSummary, base: string, sha: string, pushed: boolean, since: number, others = 0): void {
    this.skipped.delete(a.id);
    this.oneByOne.delete(a.id);
    // The target moved: work waiting to be tried again once it does is due now.
    this.lastHead.set(projectId, sha);
    const rec: LocalMergeRecord = { id: (this.o.newId ?? randomUUID)(), projectId, agentId: a.id, sha, pushed, at: this.now, base };
    this.saveMerges([...this.merges(), rec]);
    this.o.log?.debug('local landing: merged verified work', { agent: a.id });
    const landing = this.clock.finish(a.id, this.now);
    this.firstSeen.delete(a.id);
    try {
      if (landing) this.o.onLanded?.(a.id, landing, since);
    } catch {}
    this.o.track(pushed ? 'pushed' : 'merged');
    try {
      this.o.onMerged?.(projectId, a.id);
    } catch {}
    this.o.notify({
      level: 'info',
      message: `Merged ${a.title} into ${base}${pushed ? ' and pushed it' : ''} (${others ? `checked together with ${others} ${others === 1 ? 'other' : 'others'}` : 'verified'}).`,
      agentId: a.id,
      revert: { mergeId: rec.id },
    });
  }

  // ---------------------------------------------------------------- batches (ADR 0038, Batches)

  /**
   * The agent's work is being checked or landed together with others: keep branches current, PR auto-fix and conflict
   * rounds leave it alone (GitService.inLandingBatch).
   */
  inBatch(agentId: string): boolean {
    for (const b of this.batches.values()) if (b.members.some((m) => m.agentId === agentId)) return true;
    for (const ids of this.building.values()) if (ids.has(agentId)) return true;
    return false;
  }

  /** Files changed in a worktree: looked at again when the agent there is in a batch. */
  noteWorktreeChanged(path: string): void {
    for (const b of this.batches.values()) {
      if (!b.members.some((m) => m.a.worktreePath && samePath(m.a.worktreePath, path))) continue;
      this.poke();
      return;
    }
  }

  /** A board changed (a member's card may be in Won't do now): looked at again while a batch is being checked. */
  noteCardsChanged(): void {
    if (this.batches.size) this.poke();
  }

  /** The agent may be checked together with others: no fixer, not skipped or blocked before, not `oneByOne` or `landsAlone`. */
  private batchable(a: AgentSummary, base: string): boolean {
    const fp = a.verification?.fingerprint;
    return baseBranchOf(a) === base && !this.o.fixesMain?.(a.id) && this.skipped.get(a.id)?.fp !== fp && this.blocked.get(a.id)?.fp !== fp && this.oneByOne.get(a.id) !== fp && !(fp && this.o.landsAlone?.(a, fp));
  }

  /**
   * Build a batch on the landing target (`head`) from the candidates, oldest first, and start its check. False when
   * fewer than two can be checked together: the oldest goes one at a time. True too when git has no identity to build it
   * with: the project holds and everything stays queued.
   */
  private async startBatch(deps: LandingBatchDeps, projectId: string, base: string, head: string, push: boolean, passed: ReadonlySet<string>): Promise<boolean> {
    const size = landingBatchOf(this.o.settings(), projectId);
    if (size < 2) return false;
    const list = this.candidates(projectId, passed).filter((a) => this.batchable(a, base));
    if (list.length < 2 || !(await deps.supported(projectId).catch(() => false))) return false;
    const members: Batch['members'] = [];
    const ids = new Set<string>();
    this.building.set(projectId, ids);
    try {
      for (const a of list) {
        if (members.length >= size) break;
        if (!this.stillOn(projectId)) return false;
        const fp = a.verification!.fingerprint!;
        const still = async () => (await this.o.verified(a.id).catch(() => undefined)) === fp;
        // Changed since verified: the gate's own re-verify looks at it.
        if (!(await still()) || !(await this.mayLand(a, fp))) continue;
        ids.add(a.id);
        try {
          const r = await deps.stack(a.id, { onto: members[members.length - 1]?.sha ?? head, still });
          if (r.ok) {
            members.push({ agentId: a.id, fp, pinned: r.pinned, sha: r.sha, a });
            continue;
          }
          // It conflicts with main or the ones before it: one at a time later, where conflicts reach the agent.
          this.oneByOne.set(a.id, fp);
          this.info('Left out of a landing batch: it conflicts', { project: projectId, agent: a.id, files: r.conflicts.length });
        } catch (err) {
          if (isMissingIdentity(err)) {
            this.identityFailed(projectId);
            return true;
          }
          if (!this.o.isChanged(err)) this.o.log?.warn('local landing: could not add work to a batch', errText(err));
        }
        ids.delete(a.id);
      }
      if (members.length < 2 || !this.stillOn(projectId)) return false;
      const last = members[members.length - 1]!.sha;
      // Never check the same tree twice: a gate batch (or an earlier landing batch) that passed on this very tree.
      const before = deps.passedBefore ? await deps.passedBefore(projectId, last).catch(() => undefined) : undefined;
      if (!this.stillOn(projectId)) return false;
      const b: Batch = { base, push, target: head, members, step: 'batch-checking', ctrl: new AbortController(), startedAt: this.now };
      this.batches.set(projectId, b);
      if (before) {
        b.result = { state: 'passed' };
        b.checkMs = 0;
        b.reused = before.source;
        this.info(`Landing: this tree already passed its checks (${sourceText(before.source)})`, { project: projectId, size: members.length, agents: members.map((m) => m.agentId) });
        this.poke();
      } else {
        this.info('Landing checks several changes together', { project: projectId, size: members.length, agents: members.map((m) => m.agentId) });
        const done = deps
          .check(projectId, last, b.ctrl.signal)
          .catch((): LandingCheckResult => ({ state: 'unknown', checks: [], why: 'error' }))
          .then((result) => {
            b.result = result;
            b.checkMs = this.now - b.startedAt;
            if (this.batches.get(projectId) === b) this.poke();
          })
          .finally(() => this.inflight.delete(done));
        this.inflight.add(done);
      }
    } finally {
      this.building.delete(projectId);
    }
    this.emitIfChanged();
    return true;
  }

  /** The project's batch is over without landing: its check stops, and it is counted once. */
  private dropBatch(projectId: string, b: Batch, outcome: Exclude<LandingBatchOutcome, 'landed'>): void {
    if (this.batches.get(projectId) !== b) return;
    this.batches.delete(projectId);
    b.ctrl.abort();
    this.trackBatch(b, outcome);
  }

  private trackBatch(b: Batch, outcome: LandingBatchOutcome): void {
    this.o.batch?.track({ outcome, size: b.members.length, checkMs: Math.max(0, b.checkMs ?? this.now - b.startedAt), reused: b.reused !== undefined });
  }

  /** Every member of a batch that did not land together goes one at a time until its work changes. */
  private toOneByOne(b: Batch): void {
    for (const m of b.members) this.oneByOne.set(m.agentId, m.fp);
  }

  /**
   * Why the batch cannot land as it was built: a member is no longer the verified work at rest (`abandoned`), or the
   * target moved. `last`: also what `mayLand` asks, right before landing; a target git cannot name then counts as changed.
   */
  private async batchChanged(projectId: string, b: Batch, last = false): Promise<'abandoned' | 'remote_moved' | undefined> {
    const cfg = this.cfg(projectId);
    if (!cfg.on || cfg.push !== b.push || landingBatchOf(this.o.settings(), projectId) < 2) return 'abandoned';
    const same = (m: LandingBatchMember) => {
      const a = this.o.agent(m.agentId);
      return !!a && this.mayEnter(a) && a.verification?.fingerprint === m.fp && baseBranchOf(a) === b.base;
    };
    if (!b.members.every(same)) return 'abandoned';
    const ok = await Promise.all(
      b.members.map(async (m) => {
        if ((await this.o.verified(m.agentId).catch(() => undefined)) !== m.fp) return false;
        return last ? this.mayLand(m.a, m.fp) : !(await this.o.cardClosed(m.agentId).catch(() => true));
      }),
    );
    if (ok.includes(false) || !b.members.every(same)) return 'abandoned';
    const main = await this.o.git.mainCheck(projectId, b.base, b.push).catch(() => undefined);
    if (main?.ok && main.head !== b.target) return 'remote_moved';
    return last && !main?.ok ? 'abandoned' : undefined;
  }

  /**
   * The project's batch, if any. True when the queue may go on: there is none, or it ended (landed, failed, or a member
   * or the target changed). False while its check runs, or it waits for Resume.
   */
  private async followBatch(projectId: string): Promise<boolean> {
    const b = this.batches.get(projectId);
    if (!b) return true;
    if (this.closed) return false;
    const why = await this.batchChanged(projectId, b);
    if (this.batches.get(projectId) !== b) return true;
    if (why) {
      this.info(why === 'remote_moved' ? 'Landing batch dropped: the target moved' : 'Landing batch dropped: one of its changes is no longer ready to land', { project: projectId, size: b.members.length });
      this.dropBatch(projectId, b, why);
      return true;
    }
    if (!b.result || this.paused) return false;
    if (b.result.state === 'passed') return this.landBatch(projectId, b);
    if (b.result.state === 'cancelled') {
      // Not by this queue: the landing worktree went (a setting), or oIDE quits.
      this.dropBatch(projectId, b, 'abandoned');
      return true;
    }
    this.info('Landing batch did not pass its checks: one at a time', { project: projectId, size: b.members.length, checks: b.result.checks, ...(b.result.state === 'unknown' ? { unknown: b.result.why } : {}) });
    this.toOneByOne(b);
    this.dropBatch(projectId, b, 'failed');
    return true;
  }

  /** The batch passed: look at every member and the target once more, then advance the target to its last commit. */
  private async landBatch(projectId: string, b: Batch): Promise<boolean> {
    const since = this.now;
    b.step = 'merging';
    this.emitIfChanged();
    let res: Awaited<ReturnType<LandingBatchDeps['land']>>;
    try {
      res = await this.o.batch!.land(projectId, {
        base: b.base,
        push: b.push,
        target: b.target,
        members: b.members,
        beforeMerge: async () => {
          if (!this.stillOn(projectId) || (await this.batchChanged(projectId, b, true))) return false;
          if (b.push) {
            b.step = 'pushing';
            this.emitIfChanged();
          }
          return this.stillOn(projectId);
        },
      });
    } catch (err) {
      b.step = 'batch-checking';
      if (isMissingIdentity(err)) {
        // No fault of its members: they are queued again, and the next batch need not run its checks again (`passedBefore`).
        this.dropBatch(projectId, b, 'abandoned');
        this.identityFailed(projectId);
        return false;
      }
      // Paused meanwhile: the answer is kept, and looked at again on Resume.
      if (this.o.isChanged(err) && this.paused) return false;
      const why = this.o.isChanged(err) ? await this.batchChanged(projectId, b, true) : undefined;
      // Git refused, or nothing to see changed: a batch built again would end the same way after another full check.
      if (!why && this.stillOn(projectId)) this.toOneByOne(b);
      this.info('Landing batch not landed', { project: projectId, size: b.members.length, ...(this.o.isChanged(err) ? {} : { error: errText(err) }) });
      this.dropBatch(projectId, b, why ?? 'abandoned');
      return true;
    }
    if (!res.ok) {
      if (res.reason === 'moved') {
        this.info('Landing target moved; the batch is built again on it', { project: projectId, size: b.members.length });
        this.o.track('remote_moved');
        this.dropBatch(projectId, b, 'remote_moved');
        return true;
      }
      this.dropBatch(projectId, b, 'abandoned');
      // Push off, a person's uncommitted changes are in the way of one of them: on their own only that one waits.
      if (res.reason === 'blocked') this.toOneByOne(b);
      else this.refusedPush(projectId, b.base, b.target, `${b.members.length} changes checked together`, res.error, b.members[0]!.agentId);
      return true;
    }
    if (res.checkout) this.noteCheckout(projectId, b.base, b.members[b.members.length - 1]!.sha, res.checkout);
    for (const m of b.members) this.noteLanded(projectId, m.a, b.base, m.sha, res.pushed, since, b.members.length - 1);
    this.trackBatch(b, 'landed');
    this.batches.delete(projectId);
    return true;
  }

  /**
   * Push on: the project folder's checkout of the base branch followed the landing, or stayed behind (git refused:
   * local changes, its own commits, an operation in progress). Behind is no hold: the status says so, and it is said
   * once until the checkout catches up.
   */
  private noteCheckout(projectId: string, base: string, sha: string, c: CheckoutFollow): void {
    if (c.followed) {
      this.o.track('checkout_followed');
      this.behind.delete(projectId);
      return;
    }
    this.o.track('checkout_behind');
    const was = this.behind.get(projectId);
    const note = { branch: base.slice(0, 250), commits: Math.max(1, c.behind), why: c.why, sha };
    this.behind.set(projectId, note);
    if (was) return;
    this.info('The project folder stays behind the landed work', { project: projectId, why: c.why, commits: note.commits });
    this.o.notify({ level: 'info', message: localLandingBehindText(note), showChanges: { projectId } });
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
    const d = detail && Object.keys(detail).length > 0 ? detail : undefined;
    const queued = this.candidates(projectId).length;
    const prev = this.holds.get(projectId);
    const line = { project: projectId, reason, ...(d?.operation ? { operation: d.operation } : {}), ...(d?.files ? { files: d.files, ...(d.more ? { more: d.more } : {}) } : {}), ...(d?.branch ? { branch: d.branch } : {}), queued };
    if (!prev) {
      this.holds.set(projectId, { reason, ...(d ? { detail: d } : {}), since: this.now, notified: false });
      this.info(`Landing hold started: ${localLandingHoldDetailText(reason, d)}`, line);
      this.o.track('held', { reason, queued });
    } else if (prev.reason !== reason || JSON.stringify(prev.detail ?? null) !== JSON.stringify(d ?? null)) {
      const { detail: _old, ...rest } = prev;
      this.holds.set(projectId, { ...rest, reason, ...(d ? { detail: d } : {}) });
      this.info(`Landing hold goes on: ${localLandingHoldDetailText(reason, d)}`, { ...line, was: prev.reason });
    }
    const rec = this.holds.get(projectId)!;
    if (rec.notified || queued === 0 || this.now - rec.since < HOLD_NOTIFY_MS) return;
    rec.notified = true;
    const name = this.o.project(projectId)?.name;
    this.o.notify({
      level: 'warning',
      message: `Landing holds${name ? ` in ${name}` : ''}: ${localLandingHoldDetailText(reason, d)}. ${queued} Verified ${queued === 1 ? 'agent waits' : 'agents wait'}. ${holdNextStep(reason)}`,
      ...(localLandingHoldActions(reason).includes('show_changes') ? { showChanges: { projectId } } : {}),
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
    const steps = new Map([...this.current.values()].map((c): [string, LocalLandingStep] => [c.agentId, c.step]));
    for (const b of this.batches.values()) for (const m of b.members) steps.set(m.agentId, b.step);
    for (const id of new Set([...queued, ...steps.keys(), ...this.clock.ids()])) {
      const step = steps.get(id);
      const a = this.o.agent(id);
      const phase = step ? { state: step === 'batch-checking' ? ('checking' as const) : step } : a && this.idlePhase(a, queued.has(id));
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
      // `main_dirty` here is only the clock's code for "blocked by uncommitted files"; no hold text is said for it.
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
