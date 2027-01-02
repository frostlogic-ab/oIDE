import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GhCli,
  Git,
  commit as gitCommit,
  discard as gitDiscard,
  detectOverlaps,
  diffStat,
  fileDiffs,
  gitFetch,
  gitPull,
  gitPullDiverged,
  gitPush,
  isPushRejected,
  mergeRemoteBranch,
  pushRemote,
  log as gitLog,
  autoStashNote,
  branchSubjects,
  changedFiles,
  composePr,
  withClosesLine,
  readPrConventions,
  mergeLocal as gitMergeLocal,
  mergeRefInto,
  missingIdentity,
  keepBothWouldResolve,
  mergeKeepingBothSides,
  type KeepBothResult,
  revertMerge as gitRevertMerge,
  behindCount,
  buildMergeCommit,
  checkoutOf,
  commitTree,
  fetchBranchOf,
  followCheckout,
  gitAtLeast,
  landingRemote,
  stackMergeCommit,
  operationInProgress,
  pushCommit,
  revertTree,
  type FollowRefusal,
  type FollowResult,
  parseMergeTree,
  predictMerge as gitPredictMerge,
  pushState,
  prHoldsBranch,
  pushedElsewhere,
  AGENT_TRAILER,
  isSafeRef,
  isInside,
  samePath,
  syncState,
  listBranches,
  switchBranch as gitSwitchBranch,
  type DivergedPullResult,
  type DivergedStrategy,
  type BranchRules,
  type LiveWorktree,
  type CiNotRun,
  type MergeForecast,
  type PrInfo,
  type WorktreeManager,
} from '@oide/git';
import {
  budgetHeld,
  countBucket,
  prFixHeldLine,
  BASE_CONFLICT_RETRIED,
  baseConflictHeldLine,
  forgeAutoMergeOn,
  landingModeOf,
  localLandingHoldDetailText,
  parseIssueUrl,
  sameRepo,
  sensitivePathReason,
  type AgentPrInfo,
  type AgentStatus,
  type BaseConflictHeldReason,
  type CiFailureMessage,
  type AgentSummary,
  type BranchList,
  type BranchSource,
  type CommandOutput,
  type CommitInfo,
  type FileDiff,
  type LocalLandingHold,
  type LocalLandingHoldDetail,
  LOCAL_LANDING_HOLD_FILES,
  type MergeConflictsMessage,
  type MergePrediction,
  type OverlapWarning,
  type PrFixHeldReason,
  type Project,
  type Settings,
  type SyncState,
  type UserMessage,
  type WorktreeInfo,
} from '@oide/protocol';
import type { SettingsService, Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError } from '../ipc/router.js';
import { isAllowedExternalUrl } from '../security/external.js';
import { cleanupBackoffMs } from '../reliability/cleanup-queue.js';
import { WatcherLostError } from '../watcher/watcher-process.js';
import type { ProjectsService } from './projects.js';
import { CHECKS_POLL_MS, PrWatcher, toAgentPr } from './pr-watch.js';
import { LeftoversService } from './leftovers.js';
import { noteConflictFiles } from './conflict-hotspots.js';
import type { BaseMove } from './landed-notice.js';

/** Minimal view of the agents the git service needs (avoids a cycle with AgentsService). */
export interface AgentLookup {
  list(): AgentSummary[];
  get(agentId: string): AgentSummary | undefined;
  setDiff(agentId: string, diff: AgentSummary['diff']): void;
  /** The branch's pull request (tile "View PR", PR-merged archive). */
  setPr?(agentId: string, pr: AgentSummary['pr']): void;
  /** "Resolving merge conflicts" on the tile (set after the conflicts were sent). */
  setMergeConflict?(agentId: string, info: AgentSummary['mergeConflict']): void;
  /** "Conflicts with main" on the tile (keep branches current): set and cleared by the keep-current round. */
  setBaseConflict?(agentId: string, info: AgentSummary['baseConflict']): void;
  /** "Resolved by oIDE: kept both sides" (Review): set after a merge of main whose add/add conflicts oIDE resolved. */
  setKeptBoth?(agentId: string, info: AgentSummary['keptBoth']): void;
  /** "Fixing CI" / "Fixing PR conflicts" on the tile (PR auto-fix). */
  setPrFix?(agentId: string, fix: AgentSummary['prFix']): void;
  /** Review's "PR #12 conflicts with main, but …" (PR auto-fix could not send an Autopilot agent the conflicts). */
  setPrFixHeld?(agentId: string, held: AgentSummary['prFixHeld']): void;
  /** It pushed its work to another branch's pull request (AgentPushedTo): set by `notePushedTo`. */
  setPushedTo?(agentId: string, info: AgentSummary['pushedTo']): void;
  /** An archived agent's summary (Archived view), or undefined. */
  archived?(agentId: string): AgentSummary | undefined;
  /** Back to the Wall (resumable when its session and worktree exist). */
  unarchive?(agentId: string): Promise<AgentSummary>;
  /** Deliver a message; a stopped agent is resumed with `--resume` (queued under Max running). */
  /** `byPerson`: the person asked for it (Ask to resolve), so it may continue an agent over its budget per card. */
  send?(agentId: string, msg: UserMessage, opts?: { byPerson?: boolean }): void | Promise<void>;
  /** Resume a paused agent so a held message is delivered. */
  resume?(agentId: string, opts?: { byPerson?: boolean }): Promise<void>;
}

const LIVE: ReadonlySet<AgentStatus> = new Set(['starting', 'running', 'needs-permission']);
const PROJECT_FOLDER = 'This agent works in the project folder; there is no branch to merge.';
const WORKTREE_DELETED = "Its worktree was deleted, so the agent can't resolve conflicts there. Resolve them by hand, or hand them to a new agent.";

interface Subscription {
  unsubscribe(): Promise<void>;
}
/**
 * `paths`: the absolute paths that changed; null when the watcher could not say which.
 * `onError`: a running watcher lost events and may never call again; the caller unsubscribes it and starts a new one.
 */
export type WatchFn = (dir: string, onChange: (paths: string[] | null) => void, onError: (err: unknown) => void) => Promise<Subscription>;
export type CheckoutChangeFn = (path: string, projectId: string, paths: string[] | null) => void;

/** Wait before watching a checkout again after its watcher reported an error; doubles while errors repeat, up to the max. */
export const WATCH_RETRY_MS = 1000;
export const WATCH_RETRY_MAX_MS = 5 * 60_000;
/** A watcher that ran this long before its error starts again from the first wait. */
export const WATCH_STABLE_MS = 60_000;

/** One watched checkout (`GitService.watch`), kept while its watcher is replaced after an error. */
interface CheckoutWatch {
  projectId: string;
  /** The running or starting subscription; after an error, the closing of the dead one (resolves to undefined). */
  sub: Promise<Subscription | undefined>;
  /** False from an error until the next subscription is up. */
  live: boolean;
  /** When the current subscription started. */
  since: number;
  /** Counts subscriptions and errors, so late callbacks of a replaced watcher are ignored. */
  run: number;
  /** Errors in a row; 0 until the first one. */
  errors: number;
  retry?: ReturnType<typeof setTimeout> | undefined;
}

/**
 * A fingerprint of the agent branch's own git state, from one git spawn (the `.git` folder is not
 * watched): the branch tip, its upstream and how far ahead/behind it is (moves on a commit, or a push
 * to any remote), and the branch on origin (moves on a push without upstream). The base branch moving
 * is not in it: that reaches Source control through its own refresh paths (fetch, project watcher).
 * Patterns that match nothing print nothing, which is still a stable fingerprint. Without a usable
 * branch name it is the commit HEAD is on.
 */
async function gitState(worktreePath: string, branch: string | undefined): Promise<string | undefined> {
  const name = branch?.replace(/^refs\/heads\//, '');
  const git = new Git({ cwd: worktreePath });
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const r =
    name && isSafeRef(name)
      ? await git.run(['for-each-ref', '--format=%(refname) %(objectname) %(upstream) %(upstream:track)', `refs/heads/${name}`, `refs/remotes/origin/${name}`], { env })
      : await git.run(['rev-parse', 'HEAD'], { okExitCodes: [0, 128], env });
  return r.stdout.trim() || undefined;
}

/**
 * One key per archived agent whose worktree is to go, `{ at, reason }` (the archive time and why it was archived):
 * Settings › Agents › Clean up worktrees, or a delete decided already (`decided`: reviewer and retrieval agents, an
 * artifact agent whose artifact went, Discard with its folder), which goes whatever the setting says. Written before
 * the delete starts and kept until the folder is gone, so a quit or a failure mid-delete is finished by the sweep
 * (`sweepArchived`: at start and on every cleanup tick, 5 minutes). `tries` and `nextAt`: failed tries so far, and the
 * earliest next background try (the backoff of the cleanup queue; the start-up sweep ignores it).
 */
const CLEANUP_KEY = (agentId: string) => `wtcleanup:${agentId}`;
const CLEANUP_PREFIX = 'wtcleanup:';
/** The key versions before every archived agent was cleaned up wrote for merged agents: the merge time alone. */
const LEGACY_MERGED_PREFIX = 'merged:';
export type CleanupReason = 'merged' | 'pr-merged' | 'completed' | 'archived-by-user';
const CLEANUP_REASONS: readonly CleanupReason[] = ['merged', 'pr-merged', 'completed', 'archived-by-user'];
type CleanupEntry = { at: number; reason: CleanupReason; decided?: true; tries?: number; nextAt?: number };
export type CleanupOutcome = 'removed' | 'kept_uncommitted' | 'recycled' | 'failed';
const CLEANUP_REASON_PROP = { merged: 'merged', 'pr-merged': 'pr_merged', completed: 'completed', 'archived-by-user': 'archived_by_user' } as const;
/** `prCache` key: the project and the branch (branch names repeat across projects). */
const prKey = (projectId: string, branch: string) => `${projectId}\0${branch}`;
const AUTOFIX_KEY = (agentId: string) => `prfix:${agentId}`;

/** Every failed check of the PR is one that produced no result about the code (`checks.notRun`). */
export function ciOnlyNotRun(checks: AgentPrInfo['checks']): boolean {
  const n = checks?.notRun?.length ?? 0;
  return !!checks && n > 0 && checks.failed <= n;
}

const NOT_RUN_WHY: Record<CiNotRun['reason'], string> = { 'no-runner': 'no runner', 'knock-on': 'cancelled because another job failed' };

/** The PR comment for CI that did not run: "CI did not run `Unit tests (macos-latest)`: no runner". */
export function ciNotRunComment(notRun: readonly CiNotRun[], headSha: string | undefined): string {
  // Check names come from the repository: one line, no backticks, in code spans (no mentions or links).
  const name = (s: string) => `\`${s.replace(/[`\r\n]/g, ' ').trim().slice(0, 200)}\``;
  const lines = notRun.slice(0, 20).map((n) => `- CI did not run ${name(n.name)}: ${NOT_RUN_WHY[n.reason]}`);
  const head = headSha ? ` on ${headSha.slice(0, 7)}` : '';
  return [
    `oIDE: these checks${head} produced no result about the code, so no agent was asked to fix them.`,
    '',
    ...lines,
    '',
    'Rerun the failed jobs from the Checks tab once GitHub has a runner for them.',
  ].join('\n');
}

/** Fixes of one kind oIDE sends in a row for one PR before it leaves the PR to the user. */
export const MAX_AUTO_FIXES = 3;
const AUTOFIX_HANDLED_MAX = 50;
/** A fix the agent never got to (no run since it was sent) is dropped after this long. */
const AUTOFIX_STALE_MS = 6 * 60 * 60_000;
type AutoFixKind = NonNullable<AgentSummary['prFix']>['kind'];
interface AutoFixState {
  pr: number;
  /** `kind:headSha` already sent (or given up on): never sent twice. */
  handled: string[];
  /** Fixes sent in a row, per kind; reset when the problem clears. */
  streak: Record<AutoFixKind, number>;
}
/** Statuses at which an agent gets its PR's problem: its turn is over and nobody waits on it. */
const AUTOFIX_FROM: ReadonlySet<AgentStatus> = new Set(['ready-for-review', 'done', 'stopped']);
/** The agent is (about to be) working on the fix. */
const WORKING: ReadonlySet<AgentStatus> = new Set(['queued', 'starting', 'running', 'needs-permission']);
/** The agent's turn ended: push a submitted fix, or drop one it did not submit. */
const FIX_OVER: ReadonlySet<AgentStatus> = new Set(['ready-for-review', 'done', 'stopped', 'error', 'has-question', 'turn-ended', 'waiting-on-job']);
/**
 * Merge conflicts oIDE sent: the turn that had them ended without a submit. A question keeps them (the
 * person's answer continues the same resolution), and so does a person's Stop (they took over: nothing of
 * oIDE's resumes the agent for them).
 */
const CONFLICT_OVER: ReadonlySet<AgentStatus> = new Set(['turn-ended', 'waiting-on-job', 'ready-for-review', 'done', 'error']);
/** Merge conflicts oIDE sent are still on their way to the agent, or it works on them: never dropped. */
const CONFLICT_PENDING: ReadonlySet<AgentStatus> = new Set([...WORKING, 'paused', 'rate-limited']);
/** Merge conflicts sent this recently are never dropped because the PR merges cleanly (the agent may not have started). */
const CONFLICT_SETTLE_MS = 2 * 60_000;
/** Landing (ADR 0038): verified fingerprints already published (or tried) per agent, in `ui_state`. */
const LANDING_KEY = (agentId: string) => `landing:${agentId}`;
const LANDING_HANDLED_MAX = 20;
export type AutoOpenOutcome = 'opened' | 'pushed' | 'failed' | 'skipped';
/**
 * Local landing: the target Verified work lands on (`landingTarget`): its commit and short ref name, or why the
 * project's queue holds.
 */
export type LocalMainCheck = { ok: true; head: string; ref: string } | { ok: false; hold: Exclude<LocalLandingHold, 'paused'>; detail?: LocalLandingHoldDetail };
/** Why a checkout of the landing target did not follow a landing (`followCheckout`). */
export type CheckoutFollow = { followed: true } | { followed: false; behind: number; why: FollowRefusal };
/**
 * `advanceTarget`: the target moved as a fast-forward (`checkout`: how its checkout followed, with push on); or not:
 * `moved` (the target is no longer `from`: the remote moved, or a person committed), `blocked` (git refused to
 * fast-forward the checkout over these uncommitted files), `push_refused` (git's reason).
 */
type TargetAdvance =
  | { ok: true; checkout?: CheckoutFollow }
  | { ok: false; reason: 'moved' }
  | { ok: false; reason: 'blocked'; blockedBy: string[] }
  | { ok: false; reason: 'push_refused'; error: string };
/** `landCommit`: landed as `sha` (pushed with push on), or why not (nothing landed). */
export type LandCommitResult = { ok: true; sha: string; pushed: boolean; checkout?: CheckoutFollow } | Exclude<TargetAdvance, { ok: true }>;
/** One agent of a landing batch (ADR 0038, Batches): its pinned branch commit, and its merge commit in the chain. */
export interface BatchMember {
  agentId: string;
  pinned: string;
  sha: string;
}
/** `landBatch`: the whole chain landed, each member with its own merge commit; or nothing did. */
export type LandBatchResult = { ok: true; pushed: boolean; checkout?: CheckoutFollow } | Exclude<TargetAdvance, { ok: true }>;
/** Landing: the worktree is no longer the verified one (or the agent went back to work) right before the commit. */
export class LandingChanged extends Error {
  constructor() {
    super('The work changed since it was verified.');
    this.name = 'LandingChanged';
  }
}
/**
 * Auto-merge through the forge (ADR 0038): per agent, in `ui_state`. `pr`: the PR it is about.
 * `requestedHead`: the head oIDE asked GitHub to auto-merge (cleared when oIDE turns it off again).
 * `failed`: `on:<head>` / `off:<head>` gh refused (said once; a request is never retried for that head).
 * `personOff`: a person turned it off in Review: never asked again for this PR.
 */
const AUTOMERGE_KEY = (agentId: string) => `automerge:${agentId}`;
/** The PR oIDE created for the agent (Open pull request, or landing): only those are auto-merged. */
const OPENED_KEY = (agentId: string) => `pr-opened:${agentId}`;
interface AutoMergeState {
  pr: number;
  requestedHead?: string;
  failed: string[];
  personOff?: boolean;
}
const AUTOMERGE_FAILED_MAX = 20;
/** How long what oIDE found about a base branch's rules is trusted (per project and base). */
export const BRANCH_RULES_TTL_MS = 60 * 60_000;
/** After gh refused an auto-merge call: wait this long × 2^(n-1) before the next one in that project (at most 2 h). */
const AUTOMERGE_BACKOFF_MS = 10 * 60_000;
const AUTOMERGE_MAX_BACKOFF_MS = 2 * 60 * 60_000;
/** A turn-off gh refused is tried again on a later lookup, at most this often per agent. */
const AUTOMERGE_OFF_RETRY_MS = 2 * 60_000;
export type AutoMergeOutcome = 'requested' | 'turned_off' | 'refused_unprotected' | 'held_main_red' | 'failed' | 'skipped';
export interface BaseRules {
  base: string;
  state: BranchRules['state'];
  requiredChecks: number;
  requiredReviews: number;
  error?: string;
  checkedAt: number;
}
/**
 * Keep branches current (ADR 0038): statuses at which an agent's branch may get main merged in. Its turn
 * is over and nothing waits on it; never while it works, is paused, asked something or was stopped.
 */
const KEEP_CURRENT_FROM: ReadonlySet<AgentStatus> = new Set(['ready-for-review', 'done']);
/**
 * Work the gate brings back when main moves (`mainRetry`): Gate failed for reasons that were not the branch's,
 * or checks that fail on main too (`base-failing`).
 */
function comesBackOnMain(v: AgentSummary['verification']): boolean {
  return (v?.state === 'failed' || v?.state === 'base-failing') && !!v.mainRetry;
}

/** `behind`: the branch is behind what it lands on and merges cleanly, but only a probe ran (Keep branches current off). */
export type KeepCurrentOutcome = 'merged' | 'conflicts' | 'current' | 'behind' | 'skipped';

/** What `onBaseConflict` answers: sent (true), for a person by design (false, `off`), or held for this reason. */
export type BaseConflictSend = boolean | 'off' | BaseConflictHeldReason;

/**
 * The gate's pre-flight (`baseConflictPreflight`): whether HEAD is behind what the branch lands on, and whether
 * merging that in would conflict (`git merge-tree`, nothing touched). `files` are the conflicted paths.
 */
export interface BaseConflictPreflight {
  behind: boolean;
  conflicts: boolean;
  files: string[];
  binary: string[];
  submodules: string[];
  /** What the branch lands on (also when not behind: the gate looks again when it moves) and the HEAD the prediction was made on (empty when not behind). */
  target?: { ref: string; sha: string };
  head?: string;
}

/**
 * Work that lands on its own (ADR 0038 amendment 2026-12-09): its project lands Verified work without a person
 * (How work lands is Merge into main, or Pull request with the forge's auto-merge on) and the agent is an
 * Autopilot agent or is linked to a card on a board with Autopilot on (`onAutopilotBoard`). For such an agent a
 * conflict with what it lands on always goes to the agent as a gated round, whatever Keep branches current says.
 */
export function landsOnItsOwn(s: Settings, a: Pick<AgentSummary, 'id' | 'projectId' | 'autopilot'>, onAutopilotBoard?: (agentId: string) => boolean): boolean {
  if (!s.agents.landing) return false;
  const mode = landingModeOf(s, a.projectId);
  if (mode !== 'merge_main' && !(mode === 'pull_request' && forgeAutoMergeOn(s, a.projectId))) return false;
  return !!a.autopilot || onAutopilotBoard?.(a.id) === true;
}
const REMOTE_TTL_MS = 10 * 60_000;
/** A project fetched this recently has a fresh `origin/<base>`: the PR-conflict fix does not fetch it again. */
const BASE_FRESH_MS = 2 * 60_000;
/** First background fetch after launch, so the Projects sidebar can offer Pull without waiting a full interval. */
export const STARTUP_FETCH_MS = 15_000;
/** A focused window fetches again when the last background round is at least this old. */
export const FOCUS_FETCH_MS = 3 * 60_000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * Source control: sync state, fetch/pull/push, commits, worktree cards (ahead/behind, diff stats,
 * PR state via the user's own `gh`), overlap warnings, diffs, local merge and cleanup. Watches each
 * checkout (through the file watcher process, main/watcher/) and refreshes tile diff counts with a debounce; fetches every
 * Settings > Agents > fetch interval minutes. Emits `git.changed { projectId }`.
 */
export class GitService {
  readonly gh: GhCli;
  /** Settings › Projects › Agent branches and worktrees. */
  readonly leftovers: LeftoversService;
  /** Polls open/draft PRs; a merged one archives its agent (pr-watch.ts). */
  readonly prs: PrWatcher;
  private readonly lastFetchAt = new Map<string, number>();
  private readonly prCache = new Map<string, { at: number; pr: PrInfo | undefined }>();
  /** `worktrees()`: whether a finished PR found by branch name holds the agent's branch (agent, PR, head → verdict), 5 minutes. */
  private readonly prHeld = new Map<string, { at: number; holds: boolean }>();
  /** Whether each project has a git remote (`git remote`), refreshed on fetch or after REMOTE_TTL_MS. */
  private readonly remotes = new Map<string, { at: number; has: boolean }>();
  private readonly watchers = new Map<string, CheckoutWatch>();
  /** Checkouts whose watcher is being closed (`unwatch`). */
  private readonly closing = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private fetchTimer: ReturnType<typeof setInterval> | undefined;
  private startupFetchTimer: ReturnType<typeof setTimeout> | undefined;
  /** The background fetch round in flight (one at a time), and when the last one started. */
  private fetchRound: Promise<void> | undefined;
  private lastRoundAt = 0;
  private checksTimer: ReturnType<typeof setInterval> | undefined;
  private fetchMinutes = -1;
  private closed = false;
  /** Background git work (diff refreshes, periodic fetch) that dispose() waits for. */
  private readonly inflight = new Set<Promise<unknown>>();
  /** Agents whose worktree cleanup is running (one at a time per agent: the running one settles the key). */
  private readonly cleaning = new Set<string>();
  /** The archived-agent sweep in flight (one at a time: start and cleanup ticks share it). */
  private sweeping: Promise<string[]> | undefined;
  /** Merge predictions per agent, valid while the main checkout's HEAD and the branch stay on the same commits. */
  private readonly predictions = new Map<string, { key: string; forecast: MergeForecast }>();
  /** Files the last real merge of each agent stopped on (prediction missed it, or git is too old to predict). */
  private readonly mergeConflicts = new Map<string, string[]>();
  /** PR auto-fix: agents with a send or push in flight, and agents seen working on their fix. */
  private readonly autoFixBusy = new Set<string>();
  private readonly fixWorking = new Set<string>();
  /** Agents seen working on merge conflicts oIDE sent them: the `sentAt` of those conflicts. */
  private readonly conflictWorking = new Map<string, number>();
  /** Conflicts with main sent by the keep-current path (`askToResolveBase`): the `sentAt` of that mark. */
  private readonly baseSent = new Map<string, number>();
  /** Failed CI checks sorted per agent (`sortCi`), kept while the PR head and its failed checks stay the same. */
  private readonly ciSorted = new Map<string, { key: string; notRun: CiNotRun[] }>();
  /**
   * The verification gate (set by core, ADR 0036): a submitted PR fix is pushed only once the gate
   * reached Verified (`push`), or when it does not apply; `wait` while it works; `hand-over` when it failed.
   * With `kind: 'conflicts'` a fix whose checks passed is pushed while the reviewer is still to come.
   */
  prGate: ((agentId: string, kind?: AutoFixKind) => 'push' | 'wait' | 'hand-over') | undefined;
  /** A pull request oIDE created (by the button or by landing; not one already open): a flow moment (Usage › Flow). Set by core. */
  onPrOpened: ((agentId: string) => void) | undefined;
  /**
   * Landing (set by core, ADR 0038): what `autoOpenPr` asks before it publishes anything. `verified`:
   * the fingerprint the gate reached Verified on, when the worktree still matches it (else undefined).
   * `needsPerson`: the work touches paths that always need a person (ADR 0035). `commentOnCard`: an oIDE
   * comment on the board card the agent is linked to, if any.
   */
  landing:
    | {
        verified(agentId: string): Promise<string | undefined>;
        needsPerson(agentId: string): Promise<boolean>;
        /**
         * Verified with no check run while the project declares checks (ADR 0036 amendment 2026-12-02):
         * never published, auto-merged or landed. Throwing counts as true (fail closed).
         */
        uncheckedDeclared?(agentId: string): Promise<boolean>;
        commentOnCard?(a: AgentSummary, text: string): Promise<void>;
        /**
         * The agent's card sits in a closed column (a done column that is not the merged one, e.g. Won't
         * do): nobody wants the work, so it is never published. Throwing counts as closed (fail closed).
         */
        cardClosed?(agentId: string): Promise<boolean>;
      }
    | undefined;
  /**
   * The issue link (URL) of the board card the agent was started from, when oIDE imported that card from
   * a GitHub issue (set by core; kanban-boards.md › Sources). The PR then ends with `Closes #<n>`.
   */
  issueLink: ((a: AgentSummary) => Promise<string | undefined>) | undefined;
  /** After each background fetch round and its PR poll (set by core: the boards' issue sync). */
  afterFetch: (() => Promise<void>) | undefined;
  /**
   * Main stays green (set by core, autopilot.md): looks at the default branches' CI after each background
   * fetch round and **before** its PR poll, so the auto-merge in that poll decides on this round's state.
   */
  mainCiPoll: (() => Promise<void>) | undefined;
  /**
   * Main stays green (set by core): true while the latest CI run on the project's default branch fails and
   * the project's hold is on. The auto-merge then asks GitHub for nothing new into `base`, except for `agentId`
   * when core lets it through (a fixer of a failing main).
   */
  mainCiHold: ((projectId: string, base: string, agentId: string) => boolean) | undefined;
  /** Per agent, the PR head last held because main is red (said and counted once); gone once it is not held. */
  private readonly heldMainRed = new Map<string, string>();
  /**
   * Keep branches current (set by core): merging main into the agent's branch conflicts. With the
   * verification gate on, the gate sends the conflicts to the agent as a round (true); else (false) the
   * tile says "Conflicts with main" and Review offers Ask to resolve.
   */
  onBaseConflict: ((agentId: string) => Promise<BaseConflictSend>) | undefined;
  /** The agent is linked to a card on a board with Autopilot on (set by core from the board index and Autopilot). */
  onAutopilotBoard: ((agentId: string) => boolean) | undefined;
  /** Keep branches current (set by core): main was merged into the agent's worktree (re-verify on its own looks at it). */
  onKeptCurrent: ((agentId: string) => void) | undefined;
  /**
   * Gate failed work comes back when main moves (set by core to the verification gate): whether an agent
   * waits for main to move past `sha`, start its gate again on `sha`, or note that `sha` was tried.
   */
  gateRetry: { wants(agentId: string, sha: string): boolean; start(agentId: string, sha: string): boolean; tried(agentId: string, sha: string): void } | undefined;
  /** Keep branches current: one round at a time, and whether another was asked for meanwhile. */
  private keepRound: Promise<void> | undefined;
  private keepAgain = false;
  /** Agents whose branch got main merged in (or its conflicts sent): pushed to their open PR once Verified again. */
  private readonly keptCurrent = new Set<string>();
  /** Keep branches current left a clean merge to the merge queue: the commit of main it was left on, per agent (counted once). */
  private readonly leftForLanding = new Map<string, string>();
  /**
   * The agent's work is being checked, or landed, together with others (set by core to the local merge queue): keep
   * branches current, PR auto-fix and conflict rounds leave it alone until that is over.
   */
  inLandingBatch: ((agentId: string) => boolean) | undefined;
  /** Agents with an auto-open in flight (one at a time per agent), and those Verified again meanwhile. */
  private readonly landingBusy = new Set<string>();
  private readonly landingAgain = new Set<string>();
  /** Auto-merge: agents with a gh call in flight; base branch rules per project and base; gh failures per project. */
  private readonly autoMergeBusy = new Set<string>();
  private readonly branchRulesCache = new Map<string, BaseRules>();
  private readonly autoMergeBackoff = new Map<string, { failures: number; until: number }>();
  /** A turn-off gh refused: tried again per agent after this time (never held back by the project backoff). */
  private readonly autoMergeOffRetryAt = new Map<string, number>();

  constructor(
    private readonly o: {
      ctx: MainContext;
      store: Store;
      settings: SettingsService;
      worktrees: WorktreeManager;
      projects: ProjectsService;
      agents: AgentLookup;
      /**
       * After a full merge: archive the agent (reason `merged`, with the merge commit); its worktree is
       * deleted now when Settings › Agents › Clean up is "Right away".
       */
      archiveMerged(agentId: string, opts: { mergeCommit?: string; deleteWorktree: boolean }): Promise<void>;
      /**
       * Clean up worktrees: delete an archived agent's worktree (`deleteBranch: false` keeps its branch). True when
       * removed, `'recycled'` when it went to the warm pool.
       */
      removeWorktreeOf(agentId: string, opts?: { archivedOnly?: boolean; deleteBranch?: boolean }): Promise<boolean | 'recycled'>;
      /** Folders of the project's ready worktrees (worktree-pool.ts): oIDE's own, never leftovers or orphans. */
      readyWorktrees?(projectId: string): string[];
      watch?: WatchFn | undefined;
      background?: boolean | undefined;
      gh?: GhCli;
      /** False while the machine is offline (Electron's net.isOnline): no PR polling then. */
      isOnline?: () => boolean;
      debounceMs?: number;
      /** Test seam for the tile diff counts. */
      diffStat?: typeof diffStat;
      /** Test seam for `gitState`. */
      gitState?: (worktreePath: string, branch: string | undefined) => Promise<string | undefined>;
      /** How long dispose() waits for in-flight git commands (default 5 s). */
      disposeWaitMs?: number;
      /** Delay of the first background fetch after launch (default STARTUP_FETCH_MS). */
      startupFetchMs?: number;
      /** Test seam: the tree of a commit in a worktree (`git rev-parse <sha>^{tree}`), undefined when unknown. */
      treeOf?: (cwd: string, sha: string) => Promise<string | undefined>;
      now?: () => number;
      /**
       * A branch agents land on moved: oIDE merged into the main checkout, or a fetch, pull or push moved
       * `origin/<base>` (landed-notice.ts tells the running agents whose files it touches).
       */
      onBaseMoved?: (move: BaseMove) => void;
    },
  ) {
    this.gh = o.gh ?? new GhCli();
    this.leftovers = new LeftoversService({
      worktrees: o.worktrees,
      project: (projectId) => this.project(projectId),
      liveAgents: (projectId) => this.o.agents.list().filter((a) => a.projectId === projectId),
      archivedAgents: (projectId) => this.o.store.agents.archivedCheckouts(projectId),
      readyWorktrees: (projectId) => this.readyWorktrees(projectId),
      hasRemote: (projectId) => this.hasRemote(projectId),
      prs: async (cwd) => {
        const [open, merged] = await Promise.all([this.gh.prList(cwd, { state: 'open' }), this.gh.prList(cwd, { state: 'merged' })]);
        if (open.unavailable) return { unavailable: true };
        // Only the open list decides whether PRs were checked; without the merged list, squash-merged branches just read as unmerged.
        const error = open.error;
        return { ...(open.prs ? { open: open.prs } : {}), ...(merged.prs ? { merged: merged.prs } : {}), ...(error ? { error } : {}) };
      },
      changed: (projectId) => this.changed(projectId),
      log: o.ctx.log,
    });
    this.prs = new PrWatcher({
      gh: this.gh,
      agents: { list: () => this.o.agents.list(), setPr: (id, pr) => this.o.agents.setPr?.(id, pr) },
      trusted: (projectId) => this.o.projects.get(projectId)?.trusted ?? false,
      hasRemote: (projectId) => this.hasRemote(projectId),
      noRemote: (projectId) => this.remotes.set(projectId, { at: Date.now(), has: false }),
      intervalMinutes: () => this.o.settings.get().agents.fetchIntervalMinutes,
      ...(o.isOnline ? { isOnline: o.isOnline } : {}),
      onMerged: (a, pr) => this.archiveForMergedPr(a, pr),
      // A reused branch name finds an older agent's merged PR: never archive (and delete) work it lacks.
      ownsPr: (a, pr) => this.prHolds(a, pr),
      sortCi: (a, pr) => this.sortCi(a, pr),
      // PR auto-fix, then auto-merge through the forge (it sees a fix just sent, and turns auto-merge off).
      onPr: async (a, pr) => {
        await this.autoFixPr(a, pr).catch((err: unknown) => this.o.ctx.log.warn('PR auto-fix failed', a.id, (err as Error).message));
        await this.autoMergePr(a, pr);
      },
      log: o.ctx.log,
    });
    if (o.background) {
      this.armFetchTimer();
      this.armChecksTimer();
      o.settings.onChange(() => this.armFetchTimer());
      // Fetch soon after launch: a stale main checkout is what new agents branch from.
      this.startupFetchTimer = setTimeout(() => void this.fetchRoundNow(), o.startupFetchMs ?? STARTUP_FETCH_MS);
      this.startupFetchTimer.unref?.();
    }
  }

  // ---------------------------------------------------------------- helpers

  private project(projectId: string): Project {
    return this.o.projects.require(projectId);
  }

  private agent(agentId: string): AgentSummary {
    const a = this.o.agents.get(agentId);
    if (!a) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    return a;
  }

  /** Agents of a project that run in their own worktree (not the project folder). */
  private worktreeAgents(project: Project): Array<AgentSummary & { worktreePath: string; branch: string; baseRef: string }> {
    return this.o.agents
      .list()
      .filter((a) => a.projectId === project.id && a.worktreePath && a.branch && a.baseRef && !samePath(a.worktreePath, project.path)) as Array<AgentSummary & { worktreePath: string; branch: string; baseRef: string }>;
  }

  changed(projectId: string): void {
    this.o.ctx.emit('git.changed', { projectId });
  }

  /** `git remote` of the project's main checkout, cached (a local-only repo gets no PR lookups). */
  async hasRemote(projectId: string, refresh = false): Promise<boolean> {
    const hit = this.remotes.get(projectId);
    if (!refresh && hit && Date.now() - hit.at < REMOTE_TTL_MS) return hit.has;
    const p = this.o.projects.get(projectId);
    if (!p) return false;
    const has = (await new Git({ cwd: p.path }).out(['remote']).catch(() => '')).trim().length > 0;
    this.remotes.set(projectId, { at: Date.now(), has });
    return has;
  }

  // ---------------------------------------------------------------- main checkout

  sync(projectId: string): Promise<SyncState> {
    const p = this.project(projectId);
    const at = this.lastFetchAt.get(projectId);
    return syncState(p.path, at !== undefined ? { lastFetchAt: at } : {});
  }

  async fetch(projectId: string): Promise<SyncState> {
    const p = this.project(projectId);
    await this.watchingBase(p, [REMOTE_REFS], () => this.remote(() => gitFetch(p.path, { prune: true })));
    this.lastFetchAt.set(projectId, Date.now());
    // Only this project's PR states are stale now; other projects keep their lookups.
    for (const key of [...this.prCache.keys()]) if (key.startsWith(`${projectId}\0`)) this.prCache.delete(key);
    await this.hasRemote(projectId, true);
    this.changed(projectId);
    return this.sync(projectId);
  }

  /**
   * Fetch one branch from origin into `origin/<branch>`, nothing else (Autopilot's hold on main, which looks
   * at main on its own whatever the fetch interval says): trusted projects with a remote, online. True when
   * `origin/<branch>` moved.
   */
  async fetchBranch(projectId: string, branch: string): Promise<boolean> {
    const p = this.o.projects.get(projectId);
    if (this.closed || !p?.trusted || !isSafeRef(branch)) return false;
    if (this.o.isOnline && !this.o.isOnline()) return false;
    if (!(await this.hasRemote(projectId))) return false;
    const git = new Git({ cwd: p.path });
    const ref = `refs/remotes/origin/${branch}`;
    const before = await git.revParse(ref).catch(() => undefined);
    await this.track(() => git.run(['fetch', '--quiet', '--end-of-options', 'origin', `+refs/heads/${branch}:${ref}`], { timeoutMs: 60_000 }));
    const after = await git.revParse(ref).catch(() => undefined);
    if (after === before) return false;
    if (before && after) this.baseMoved({ projectId, ref: `origin/${branch}`, from: before, to: after });
    this.changed(projectId);
    return true;
  }

  async pull(projectId: string): Promise<SyncState> {
    const p = this.project(projectId);
    await this.watchingBase(p, [HEAD_REF, REMOTE_REFS], () => this.remote(() => gitPull(p.path)));
    this.changed(projectId);
    return this.sync(projectId);
  }

  /** Diverged main checkout: rebase on (or merge) the upstream, then optionally push. Conflicts abort (see `pullDiverged`). */
  async pullDiverged(
    projectId: string,
    strategy: DivergedStrategy,
    push: boolean,
  ): Promise<{ sync: SyncState; conflicts: string[]; pushed: boolean; pushError?: string }> {
    const p = this.project(projectId);
    let result: DivergedPullResult | undefined;
    await this.watchingBase(p, [HEAD_REF, REMOTE_REFS], () =>
      this.remote(async () => {
        result = await gitPullDiverged(p.path, strategy);
      }),
    );
    this.changed(projectId);
    if (!result!.ok) return { sync: await this.sync(projectId), conflicts: result!.conflicts, pushed: false };
    if (!push) return { sync: await this.sync(projectId), conflicts: [], pushed: false };
    try {
      await gitPush(p.path);
      this.changed(projectId);
      return { sync: await this.sync(projectId), conflicts: [], pushed: true };
    } catch (err) {
      return { sync: await this.sync(projectId), conflicts: [], pushed: false, pushError: (err as Error).message };
    }
  }

  async push(projectId: string): Promise<SyncState> {
    const p = this.project(projectId);
    // "Not on a remote yet" offers Push; with no remote at all git only says "Could not read from remote repository".
    const remotes = (await new Git({ cwd: p.path }).out(['remote']).catch(() => '')).trim();
    if (!remotes) throw new IpcError(`${p.name} has no git remote to push to. Add one with "git remote add origin <url>", then push again.`, 'git_failed');
    await this.watchingBase(p, [REMOTE_REFS], () => this.remote(() => gitPush(p.path)));
    this.changed(projectId);
    return this.sync(projectId);
  }

  /**
   * Run `fn` (a merge into the main checkout, a fetch, pull or push) and report every watched ref it moved to
   * `onBaseMoved` (landed-notice.ts). `HEAD_REF` is the main checkout's branch; `REMOTE_REFS` every `origin/*`.
   * Nothing extra runs without the hook.
   */
  private async watchingBase<T>(p: Project, watched: string[], fn: () => Promise<T>, landed?: AgentSummary): Promise<T> {
    if (!this.o.onBaseMoved) return fn();
    const patterns = async () => (await Promise.all(watched.map((w) => (w === HEAD_REF ? headBranchRef(p.path) : Promise.resolve(w))))).filter((w): w is string => !!w);
    const watchedNow = await patterns();
    const before = await refShas(p.path, watchedNow);
    const result = await fn();
    const after = await refShas(p.path, watchedNow);
    for (const [ref, to] of after) {
      const from = before.get(ref);
      if (from && from !== to) this.baseMoved({ projectId: p.id, ref: shortRef(ref), from, to, ...(landed ? { landed } : {}) });
    }
    return result;
  }

  private baseMoved(move: BaseMove): void {
    if (this.closed) return;
    try {
      this.o.onBaseMoved?.(move);
    } catch (err) {
      this.o.ctx.log.debug('base move hook failed', (err as Error).message);
    }
  }

  /** The ref the agent's branch lands on (`main`, or `origin/main` through a PR): see `landsOn`. */
  async landingRef(a: AgentSummary): Promise<string | undefined> {
    const p = this.o.projects.get(a.projectId);
    return p ? (await this.landsOn(a, p))?.ref : undefined;
  }

  private async remote(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    }
  }

  async commit(projectId: string, message: string, files?: string[]): Promise<CommitInfo> {
    const p = this.project(projectId);
    try {
      const c = await gitCommit(p.path, { message, ...(files ? { files } : {}) });
      this.changed(projectId);
      return c;
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    }
  }

  /** Revert uncommitted changes in the project's main checkout (all of them, or `files`). */
  async discard(projectId: string, files?: string[]): Promise<{ reverted: number }> {
    const p = this.project(projectId);
    try {
      const reverted = await gitDiscard(p.path, files ? { files } : {});
      return { reverted: reverted.length };
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    } finally {
      this.changed(projectId);
    }
  }

  /** Branches the main checkout can switch to. */
  async branches(projectId: string): Promise<BranchList> {
    const p = this.project(projectId);
    try {
      return await listBranches(p.path);
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    }
  }

  /**
   * Check out another branch in the project's main checkout. Not while an agent works in the project
   * folder: its files and git commands would switch under it.
   */
  async switchBranch(projectId: string, branch: string, source: BranchSource): Promise<SyncState> {
    const p = this.project(projectId);
    const holder = this.o.agents
      .list()
      .find((a) => a.projectId === p.id && a.worktreePath && samePath(a.worktreePath, p.path) && !['stopped', 'error', 'done'].includes(a.status));
    if (holder) throw new IpcError(`"${holder.title}" works in the project folder. Stop it or merge its work before switching branches.`, 'conflict');
    try {
      await gitSwitchBranch(p.path, { branch, source });
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    } finally {
      this.changed(projectId);
    }
    return this.sync(projectId);
  }

  log(projectId: string, ref: string, limit: number): Promise<CommitInfo[]> {
    return gitLog(this.project(projectId).path, ref, limit);
  }

  // ---------------------------------------------------------------- worktrees

  async worktrees(projectId: string): Promise<WorktreeInfo[]> {
    const p = this.project(projectId);
    const agents = this.worktreeAgents(p);
    const prOk = agents.length > 0 && (await this.hasRemote(projectId)) && (await this.gh.available().catch(() => false));
    const out = await Promise.all(
      agents.map(async (a) => {
        const info = await this.o.worktrees.info({ projectId, path: a.worktreePath, branch: a.branch, baseRef: a.baseRef, agentId: a.id });
        let pr = prOk && !info.orphaned ? await this.prFor(projectId, a.worktreePath, a.branch) : undefined;
        // A finished PR found by branch name may be an older agent's on a reused name: shown (and stored,
        // which stops landing and polling) only when it holds the agent's branch.
        if (pr && (pr.state === 'merged' || pr.state === 'closed') && a.pr?.number !== pr.number && !(await this.prHeldCached(a, pr))) pr = undefined;
        // The same lookup puts the PR on the agent (tile "View PR #12"), also for PRs opened outside oIDE.
        const agentPr = toAgentPr(pr, Date.now());
        if (agentPr && agentPr.state !== 'merged') this.o.agents.setPr?.(a.id, agentPr);
        // No open PR of its own: it may have pushed its work to a PR opened before it (asked to fix that one).
        if (!info.orphaned && (!agentPr || (agentPr.state !== 'open' && agentPr.state !== 'draft'))) await this.notePushedTo(a.id).catch(() => undefined);
        return pr ? { ...info, pr: { state: pr.state, ...(pr.number !== undefined ? { number: pr.number } : {}), ...(pr.url ? { url: pr.url } : {}) } } : info;
      }),
    );
    // Archived agents' kept worktrees are not orphans: Unarchive can resume them.
    const known = [...agents.map((a) => a.worktreePath), ...this.o.store.agents.archivedWorktrees(projectId), ...this.readyWorktrees(projectId)];
    const orphans = await this.o.worktrees.orphans(p.path, p.id, known).catch(() => []);
    for (const o of orphans) out.push({ projectId, path: o.path, branch: o.branch ?? '', baseRef: '', ahead: 0, behind: 0, changedFiles: [], orphaned: true });
    return out;
  }

  /**
   * PR state per project and branch, cached until the project's next fetch (or 5 minutes). Keyed by
   * project too: two projects can both have an `oide/fix-tests` branch, with different PRs.
   */
  private async prFor(projectId: string, cwd: string, branch: string): Promise<PrInfo | undefined> {
    const key = prKey(projectId, branch);
    const hit = this.prCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.pr;
    const pr = await this.gh.prView(cwd, branch).catch(() => undefined);
    this.prCache.set(key, { at: Date.now(), pr });
    return pr;
  }

  /**
   * Did the agent push its work to another branch, the head of a pull request opened before it (AgentPushedTo)?
   * An agent asked to fix such a PR checks it out and pushes there itself, so its own branch never gets a PR:
   * Review must offer that PR, not Open pull request or Merge into main. Seen without network: the worktree's
   * HEAD is the tip of `<remote>/<branch>` (`pushedElsewhere`); that branch's PR comes from gh, cached like the
   * agent's own (an open one wins over a finished one, any PR over none). Not for an agent with an open PR of
   * its own, nor in untrusted projects. Once seen it stays (commits made after the push are still that PR's
   * work); a later look only refreshes it, also when the PR's branch is gone after a merge.
   */
  async notePushedTo(agentId: string): Promise<AgentSummary['pushedTo']> {
    const a = this.o.agents.get(agentId);
    const p = a ? this.o.projects.get(a.projectId) : undefined;
    if (this.closed || !a || !p?.trusted || !a.worktreePath || !a.branch || samePath(a.worktreePath, p.path) || !existsSync(a.worktreePath)) return a?.pushedTo;
    if (a.pr && (a.pr.state === 'open' || a.pr.state === 'draft')) return a.pushedTo;
    const found = await pushedElsewhere(a.worktreePath, { own: a.branch, ...(a.baseRef ? { base: a.baseRef } : {}) }).catch(() => []);
    const candidates = found.length ? found.slice(0, 3) : a.pushedTo ? [{ remote: a.pushedTo.remote, branch: a.pushedTo.branch }] : [];
    if (!candidates.length) return undefined;
    const prOk = (await this.hasRemote(a.projectId)) && (await this.gh.available().catch(() => false));
    const live = (pr?: { state: string }) => pr?.state === 'open' || pr?.state === 'draft';
    let pick: NonNullable<AgentSummary['pushedTo']> | undefined;
    for (const c of candidates) {
      const info = prOk ? toAgentPr(await this.prFor(a.projectId, a.worktreePath, c.branch), Date.now()) : undefined;
      const next = { remote: c.remote, branch: c.branch, ...(info ? { pr: { number: info.number, url: info.url, state: info.state } } : {}), at: Date.now() };
      if (!pick || (next.pr && !pick.pr) || (live(next.pr) && !live(pick.pr))) pick = next;
    }
    // Still the same agent after the awaits, and still without an open PR of its own.
    const now = this.o.agents.get(agentId);
    if (!pick || this.closed || !now || (now.pr && live(now.pr))) return now?.pushedTo;
    if (now.pushedTo?.branch === pick.branch && now.pushedTo.remote === pick.remote && now.pushedTo.pr?.state === pick.pr?.state && now.pushedTo.pr?.number === pick.pr?.number) return now.pushedTo;
    this.o.agents.setPushedTo?.(agentId, pick);
    this.o.ctx.log.debug('the agent pushed its work to another branch', { agent: agentId, pr: pick.pr?.number, state: pick.pr?.state });
    this.changed(a.projectId);
    return pick;
  }

  /**
   * A pull request needs a remote to push to and the GitHub CLI (m6: a repo without a remote can only fail).
   * `refresh`: the person just signed in to gh and checks again, so a no it gave seconds ago does not count.
   */
  async prAvailable(projectId?: string, refresh = false): Promise<CommandOutput<'git.prAvailable'>> {
    // A cached "has a remote" is trusted (REMOTE_TTL_MS), so a Source control reload spawns nothing
    // here; a cached "no remote" is checked again, so a remote added in a terminal shows at once.
    if (projectId && !(await this.hasRemote(projectId, this.remotes.get(projectId)?.has === false))) {
      return { available: false, reason: 'This project has no git remote to open a pull request against. Add one with git remote add origin <url> in a terminal.', missing: 'remote' };
    }
    if (refresh) this.gh.refresh();
    const ok = await this.gh.available().catch(() => false);
    return ok ? { available: true } : { available: false, reason: 'The GitHub CLI (gh) is not installed or not signed in. Install gh and run gh auth login in a terminal.', missing: 'gh' };
  }

  overlaps(projectId: string): Promise<OverlapWarning[]> {
    const p = this.project(projectId);
    const live: LiveWorktree[] = this.worktreeAgents(p)
      .filter((a) => existsSync(a.worktreePath))
      .map((a) => ({ agentId: a.id, path: a.worktreePath, branch: a.branch, baseRef: a.baseRef }));
    return detectOverlaps(projectId, p.path, live);
  }

  /** The agent's changes; files that configure agents, git or MCP are marked `sensitive` (SEC-12). */
  async diff(agentId: string): Promise<FileDiff[]> {
    // An archived agent (Focus, read-only) shows its changes while its worktree still exists.
    const a = this.o.agents.get(agentId) ?? this.o.store.agents.get(agentId)?.summary;
    if (!a) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    if (!a.worktreePath || !a.baseRef || (a.archived && !existsSync(a.worktreePath))) return [];
    const diffs = await fileDiffs(a.worktreePath, a.baseRef);
    return diffs.map((d) => {
      const why = sensitivePathReason(d.path) ?? (d.oldPath ? sensitivePathReason(d.oldPath) : undefined);
      return why ? { ...d, sensitive: why } : d;
    });
  }

  /**
   * Request a review (ADR 0034): commit the agent's pending files on its behalf, as Merge and Open PR
   * do, so its branch holds everything Review shows. Never under a working agent, never in the project folder.
   */
  async commitForReview(agentId: string): Promise<boolean> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path) || !existsSync(a.worktreePath)) throw new IpcError('This agent has no worktree of its own to review.', 'conflict');
    const worktree = a.worktreePath;
    return this.serialPush(a.id, async () => {
      await this.refuseWhileWorking(a, worktree, 'Request a review');
      return this.commitPending(a, worktree, 'uncommitted work', 'the review');
    });
  }

  /**
   * The agent's work as it is now (ADR 0034, "Changed since this review"): its branch tip, plus a hash
   * of any uncommitted change. Undefined without a worktree.
   */
  async workFingerprint(agentId: string): Promise<string | undefined> {
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !existsSync(a.worktreePath)) return undefined;
    const git = new Git({ cwd: a.worktreePath });
    const env = { GIT_OPTIONAL_LOCKS: '0' };
    const head = (await git.run(['rev-parse', 'HEAD'], { okExitCodes: [0, 128], env })).stdout.trim();
    const status = await git.out(['status', '--porcelain', '-z', '--untracked-files=all'], { env });
    if (!status) return head || undefined;
    const diff = await git.out(['diff', '--no-ext-diff', '--binary', 'HEAD'], { env });
    return `${head || 'none'}+${createHash('sha256').update(status).update('\0').update(diff).digest('hex').slice(0, 16)}`;
  }

  /**
   * The content a reviewer judged: the tree of the commit its verdict names (`workFingerprint` after `commitForReview`),
   * comparable with `worktreeFingerprint`. Undefined when the fingerprint names no commit of the agent's repository.
   */
  async reviewedTree(agentId: string, fingerprint: string): Promise<string | undefined> {
    const sha = /^([0-9a-f]{40,64})(?:\+|$)/.exec(fingerprint)?.[1];
    const worktree = this.o.agents.get(agentId)?.worktreePath;
    if (!sha || !worktree || !existsSync(worktree)) return undefined;
    const r = await new Git({ cwd: worktree }).run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{tree}`], { okExitCodes: [0, 1, 128], env: { GIT_OPTIONAL_LOCKS: '0' } });
    return r.exitCode === 0 ? r.stdout.trim() || undefined : undefined;
  }

  /**
   * The Merge button: merge the agent's branch into the main checkout (`--no-ff`), with auto-stash; cleanup
   * follows Settings. Local landing never comes here: it lands with no checkout (`landCommit`).
   * `unread`: merging from the line, where nobody read the work (`unreadCommit`).
   */
  async mergeLocal(agentId: string, opts: { autoStash?: false; unread?: boolean } = {}): Promise<{ ok: boolean; conflicts: string[]; sha?: string; autoStash?: { files: string[]; restored: boolean; note: string } }> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) throw new IpcError('This agent works in the project folder; there is no branch to merge.', 'conflict');
    const branch = a.branch;
    // Review shows committed AND uncommitted changes, so Merge merges both: pending worktree
    // changes are committed first, on the agent's behalf (Oide-Agent trailer). Not under a working
    // agent: the commit would race its own git commands and catch half-written files.
    const worktree = a.worktreePath;
    let ref = branch;
    if (existsSync(worktree)) {
      // After any Push to PR still committing or merging in the same worktree.
      await this.serialPush(a.id, async () => {
        await this.refuseWhileWorking(a, worktree, 'Merge');
        const commit = () => this.commitPending(a, worktree, 'uncommitted work', 'merging');
        if (opts.unread) ref = await this.unreadCommit(a, p, { branch, worktree }, commit);
        else await commit();
      });
    } else if (opts.unread) throw new IpcError('Its worktree is gone, so oIDE cannot check that it is still the verified work', 'conflict');
    return this.mergeIntoMainCheckout(a, p, ref, { branch, worktree }, opts);
  }

  /**
   * The commit to merge for work nobody read, or an error that says why not. The window decided on the agent's summary,
   * which does not know of an edit made by hand since the gate; here the worktree is compared with what was Verified, and
   * the paths are git's own full list of that commit (Review's diff leaves some out). What cannot be checked is refused.
   */
  private async unreadCommit(a: AgentSummary, p: Project, { branch, worktree }: { branch: string; worktree: string }, commit: () => Promise<unknown>): Promise<string> {
    const verified = await this.landing?.verified(a.id).catch(() => undefined);
    if (!verified) throw new IpcError('It changed since it was verified', 'conflict');
    if (await this.landing!.needsPerson(a.id).catch(() => true)) throw new IpcError('It needs a person', 'conflict');
    await commit();
    const git = new Git({ cwd: worktree });
    const [sha, tip] = await Promise.all([git.revParse('HEAD'), git.revParse(`refs/heads/${branch}`)]);
    if (!sha || sha !== tip || (await this.treeOf(worktree, sha)) !== verified) throw new IpcError('It changed since it was verified', 'conflict');
    // Both sides of a rename; against where the branch left main, as the merge sees it.
    const paths = (await new Git({ cwd: p.path }).out(['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', '--end-of-options', `HEAD...${sha}`], { env: { GIT_OPTIONAL_LOCKS: '0' } })).split('\0');
    if (paths.some((path) => sensitivePathReason(path))) throw new IpcError('It changes files that configure agents, git or MCP, so merge it in Review', 'conflict');
    return sha;
  }

  /** `git merge --no-ff <ref>` into the main checkout, then archive the agent when its branch is fully in. */
  private async mergeIntoMainCheckout(
    a: AgentSummary,
    p: Project,
    ref: string,
    where: { branch: string; worktree: string },
    opts: { autoStash?: false },
  ): Promise<Awaited<ReturnType<GitService['mergeLocal']>>> {
    const agentId = a.id;
    // The main checkout's branch moves: running agents whose files the merge touches hear of it (landed-notice.ts).
    const r = await this.watchingBase(p, [HEAD_REF], () => gitMergeLocal(p.path, ref, { message: `Merge ${where.branch} (${a.title})`, ...(opts.autoStash === false ? { autoStash: false } : {}) }), a);
    if (r.error && !r.conflicts.length) throw new IpcError(r.error, r.blockedBy ? 'conflict' : 'git_failed');
    // Remembered for "Ask <agent> to resolve" when the prediction could not see these conflicts.
    if (r.conflicts.length) {
      this.mergeConflicts.set(agentId, r.conflicts);
      this.noteConflicts(p.id, r.conflicts, false);
    } else this.mergeConflicts.delete(agentId);
    this.changed(p.id);
    if (r.ok && (await this.fullyMerged(p.path, where.worktree, where.branch))) {
      // Merged agents move to the Archived view (row, summary and transcript stay); worktree cleanup follows Settings.
      const cleanup = this.markForCleanup(agentId, 'merged');
      // Clean up "Right away" deletes the folder after Merge answers, never inside it: a worktree with
      // `node_modules` holds tens of thousands of files, and deleting them took from seconds to minutes
      // on Windows while Merge looked stuck. The key above makes the next start finish an interrupted delete.
      await this.o.archiveMerged(agentId, { ...(r.sha ? { mergeCommit: r.sha } : {}), deleteWorktree: false });
      if (cleanup === 'right-away') this.cleanUpInBackground(agentId);
    }
    // Main moved: the other waiting branches can be brought up to date now, not at the next fetch round.
    if (r.ok) void this.keepCurrent().catch((err: unknown) => this.o.ctx.log.warn('keeping branches current failed', (err as Error).message));
    // Uncommitted files in the main checkout that were in the way were stashed and put back (or kept in the stash).
    const autoStash = r.autoStash ? { files: r.autoStash.files, restored: r.autoStash.restored, note: autoStashNote(r.autoStash) } : undefined;
    return { ok: r.ok, conflicts: r.conflicts, ...(r.sha && r.ok ? { sha: r.sha } : {}), ...(autoStash ? { autoStash } : {}) };
  }

  // ---------------------------------------------------------------- merge conflicts

  /** A live agent, or an archived one (its record), with its project. */
  private mergeSubject(agentId: string): { a: AgentSummary; p: Project; archived: boolean } {
    const live = this.o.agents.get(agentId);
    const a = live ?? this.o.agents.archived?.(agentId);
    if (!a) throw new IpcError(`Unknown agent ${agentId}`, 'not_found');
    return { a, p: this.project(a.projectId), archived: !live };
  }

  /**
   * "Merge into main?" before merging: would the agent branch conflict with the main checkout's HEAD?
   * `git merge-tree --write-tree` (no checkout touched), cached until either commit moves.
   * Prediction sees commits only; Merge first commits the worktree's pending changes.
   */
  async predictMerge(agentId: string, opts: { refresh?: boolean; withMainStatus?: boolean } = {}): Promise<MergePrediction> {
    const { a, p, archived } = this.mergeSubject(agentId);
    const computedAt = Date.now();
    const none = (reason: string): MergePrediction => ({ agentId, status: 'unavailable', reason, files: [], binary: [], submodules: [], behind: 0, ahead: 0, canAsk: false, askBlocked: reason, computedAt });
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) return none(PROJECT_FOLDER);
    const git = new Git({ cwd: p.path });
    const [head, branchSha] = await Promise.all([git.revParse('HEAD'), git.revParse(a.branch)]);
    if (!head) return none('The main checkout has no commits yet.');
    if (!branchSha) return none(`Its branch ${a.branch} no longer exists.`);
    const key = `${head}:${branchSha}`;
    let forecast = opts.refresh ? undefined : this.predictions.get(agentId);
    if (forecast?.key !== key) {
      try {
        forecast = { key, forecast: await gitPredictMerge(git, a.branch) };
      } catch (err) {
        return none((err as Error).message);
      }
      this.predictions.set(agentId, forecast);
      if (this.predictions.size > 500) this.predictions.delete(this.predictions.keys().next().value!);
    }
    const f = forecast.forecast;
    const gone = Boolean(a.archived?.worktreeRemoved) || !existsSync(a.worktreePath);
    const askBlocked = gone ? WORKTREE_DELETED : a.resumeBlocked && !(LIVE.has(a.status) && !archived) ? a.resumeBlocked : undefined;
    let mainDirty: string[] | undefined;
    if (opts.withMainStatus) {
      const out = await git.out(['status', '--porcelain', '-z', '--untracked-files=no'], { env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => '');
      mainDirty = out
        .split('\0')
        .filter((e) => e.length > 3)
        .map((e) => e.slice(3))
        .slice(0, 200);
    }
    return {
      agentId,
      status: !f.supported ? 'unknown' : f.conflicts ? 'conflicts' : 'clean',
      ...(f.supported ? {} : { reason: `oIDE could not predict conflicts: ${f.error ?? 'git merge-tree failed'} (git 2.38 or newer is needed).` }),
      target: { ...(f.target.branch ? { branch: f.target.branch } : {}), sha: f.target.sha },
      branchSha: f.branchSha,
      files: f.files,
      binary: f.binary,
      submodules: f.submodules,
      behind: f.behind,
      ahead: f.ahead,
      ...(mainDirty ? { mainDirty } : {}),
      canAsk: !askBlocked,
      ...(askBlocked ? { askBlocked } : {}),
      computedAt,
    };
  }

  /**
   * "Ask <agent> to resolve": send the agent the merge conflicts as a message from oIDE (target
   * branch and commit, files, what to do and what never to do). An archived agent is unarchived
   * first; a stopped one is resumed with `--resume` (queued under Max running). Never merges: the
   * agent submits for review again and the user clicks Merge.
   */
  async askToResolve(
    agentId: string,
    source: 'prediction' | 'merge' | 'keep-current' = 'prediction',
    opts: { byPerson?: boolean } = {},
  ): Promise<{ status: AgentStatus; files: number; unarchived: boolean; resumed: boolean }> {
    if (source === 'keep-current') return this.askToResolveBase(agentId, opts);
    const { a, archived } = this.mergeSubject(agentId);
    const pred = await this.predictMerge(agentId, { refresh: true });
    if (pred.status === 'unavailable') throw new IpcError(pred.reason ?? PROJECT_FOLDER, 'conflict');
    if (!pred.canAsk) throw new IpcError(pred.askBlocked ?? WORKTREE_DELETED, 'conflict');
    const recorded = this.mergeConflicts.get(agentId) ?? [];
    let files: string[] = [];
    if (pred.status === 'conflicts') files = pred.files;
    else if (recorded.length) files = recorded;
    else if (pred.status === 'clean') throw new IpcError('Merging this branch would not conflict any more, so there is nothing to resolve. Merge it again.', 'conflict');
    const send = this.o.agents.send;
    if (!send) throw new IpcError('Agents cannot be messaged right now.', 'unavailable');
    let unarchived = false;
    if (archived) {
      if (!this.o.agents.unarchive) throw new IpcError('Archived agents cannot be brought back right now.', 'unavailable');
      await this.o.agents.unarchive(agentId);
      unarchived = true;
    }
    const before = this.o.agents.get(agentId) ?? a;
    const target = pred.target!;
    const ref = target.branch ?? target.sha;
    const msg: MergeConflictsMessage = {
      kind: 'merge-conflicts',
      target: ref,
      targetSha: target.sha,
      mergeRef: ref,
      fetchFirst: false,
      files,
      binary: pred.binary.filter((f) => files.includes(f)),
      submodules: pred.submodules.filter((f) => files.includes(f)),
    };
    await send(agentId, msg, opts);
    if (before.status === 'paused') await this.o.agents.resume?.(agentId, opts);
    this.o.agents.setMergeConflict?.(agentId, { target: ref, targetSha: target.sha, files, sentAt: Date.now() });
    this.mergeConflicts.delete(agentId);
    const after = this.o.agents.get(agentId) ?? before;
    this.o.ctx.log.debug('merge conflicts sent to the agent', { agent: agentId, source, files: files.length });
    // Delivered to a live process: running now. Otherwise it waits in the queue for a --resume launch.
    return { status: after.status, files: files.length, unarchived, resumed: unarchived || after.status === 'queued' || after.status === 'starting' };
  }

  /**
   * Ask to resolve "Conflicts with main" (keep branches current): the conflicts of merging the branch the
   * agent lands on into its own branch, predicted again now, go to the agent as a message from oIDE. Never
   * merges; the agent merges in its worktree, resolves, commits and submits again.
   */
  private async askToResolveBase(agentId: string, opts: { byPerson?: boolean } = {}): Promise<{ status: AgentStatus; files: number; unarchived: boolean; resumed: boolean }> {
    const a = this.agent(agentId);
    const bc = a.baseConflict;
    if (!bc) throw new IpcError('Its branch does not conflict with main, so there is nothing to resolve.', 'conflict');
    const p = this.project(a.projectId);
    if (!a.worktreePath || samePath(a.worktreePath, p.path)) throw new IpcError(PROJECT_FOLDER, 'conflict');
    if (!existsSync(a.worktreePath)) throw new IpcError(WORKTREE_DELETED, 'conflict');
    if (a.resumeBlocked && !LIVE.has(a.status)) throw new IpcError(a.resumeBlocked, 'conflict');
    const send = this.o.agents.send;
    if (!send) throw new IpcError('Agents cannot be messaged right now.', 'unavailable');
    const git = new Git({ cwd: a.worktreePath });
    const [head, targetSha] = await Promise.all([git.revParse('HEAD'), git.revParse(bc.target)]);
    if (!head || !targetSha) throw new IpcError(`oIDE could not find ${bc.target} any more. Merge it by hand.`, 'conflict');
    const f = await this.mergeTree(git, head, targetSha);
    if (!f?.conflicts) {
      if (f) this.o.agents.setBaseConflict?.(agentId, undefined);
      throw new IpcError(f ? `Merging ${bc.target} into this branch would not conflict any more, so there is nothing to resolve.` : 'oIDE could not predict the conflicts (git 2.38 or newer is needed).', 'conflict');
    }
    const msg: MergeConflictsMessage = {
      kind: 'merge-conflicts',
      target: bc.target,
      targetSha,
      mergeRef: bc.target,
      fetchFirst: false,
      files: f.files.slice(0, 1000),
      binary: f.binary,
      submodules: f.submodules,
      keepCurrent: true,
    };
    await send(agentId, msg, opts);
    if (a.status === 'paused') await this.o.agents.resume?.(agentId, opts);
    const sentAt = Date.now();
    this.o.agents.setMergeConflict?.(agentId, { target: bc.target, targetSha, files: msg.files, sentAt });
    this.baseSent.set(agentId, sentAt);
    this.o.agents.setBaseConflict?.(agentId, undefined);
    // The resolved branch goes to its open PR once Verified again (pushKeptCurrent).
    this.keptCurrent.add(agentId);
    const after = this.o.agents.get(agentId) ?? a;
    this.o.ctx.log.debug('conflicts with main sent to the agent', { agent: agentId, files: msg.files.length });
    return { status: after.status, files: msg.files.length, unarchived: false, resumed: after.status === 'queued' || after.status === 'starting' };
  }

  /** `git merge-tree --write-tree` of two commits (no checkout touched); undefined when git cannot (older than 2.38). */
  private async mergeTree(git: Git, ours: string, theirs: string): Promise<{ conflicts: boolean; files: string[]; binary: string[]; submodules: string[] } | undefined> {
    try {
      const r = await git.run(['merge-tree', '--write-tree', '-z', '--end-of-options', ours, theirs], { okExitCodes: [0, 1], env: { GIT_OPTIONAL_LOCKS: '0' } });
      if (r.exitCode === 0) return { conflicts: false, files: [], binary: [], submodules: [] };
      const parsed = parseMergeTree(r.stdout);
      return { conflicts: true, files: parsed.files, binary: parsed.binary, submodules: parsed.submodules };
    } catch {
      return undefined;
    }
  }

  // ---------------------------------------------------------------- keep branches current

  /**
   * Keep waiting branches current (Settings › Agents › Keep branches current with main, ADR 0038): after
   * each background fetch round (and after a local merge), every idle branch agent whose branch is behind
   * the branch it lands on gets that merged into its worktree when the merge is clean. One round at a
   * time; a round asked for meanwhile runs once this one is over. The same round brings back gate failed
   * work whose failure was not its branch's (`retryGateFailed`), whatever the setting, and probes the branches
   * of work that lands on its own (`landsOnItsOwn`) for conflicts with what they land on, also with the setting off.
   */
  keepCurrent(): Promise<void> {
    if (this.closed || (!this.keepCurrentOn() && !this.gateRetry && !this.o.agents.list().some((a) => this.landsOnItsOwn(a)))) return Promise.resolve();
    if (this.keepRound) {
      this.keepAgain = true;
      return this.keepRound;
    }
    this.keepRound = this.track(async () => {
      do {
        this.keepAgain = false;
        for (const a of this.o.agents.list()) {
          if (this.closed) return;
          // Gate failed work first: it decides on the head as the failed work saw it, before keep-current merges it.
          await this.retryGateFailed(a.id).catch((err: unknown) => this.o.ctx.log.debug('could not bring gate failed work back', { agent: a.id, error: (err as Error).message }));
          if (this.closed) return;
          await this.keepBranchCurrent(a.id).catch((err: unknown) => this.o.ctx.log.debug('could not keep a branch current', { agent: a.id, error: (err as Error).message }));
        }
      } while (this.keepAgain && !this.closed);
    }).finally(() => (this.keepRound = undefined));
    return this.keepRound;
  }

  /** Settings › Agents › Keep waiting branches current with main (a settings object without it counts as off). */
  private keepCurrentOn(): boolean {
    return this.o.settings.get().agents.landing?.keepCurrent === true;
  }

  /** The agent's work lands without a person (`landsOnItsOwn`): its conflicts with main always go to it as a gated round. */
  landsOnItsOwn(a: AgentSummary): boolean {
    return landsOnItsOwn(this.o.settings.get(), a, this.onAutopilotBoard);
  }

  /** The agent waits on a person or on landing: its turn is over, and nothing of oIDE's works on its branch. */
  private waitingToLand(a: AgentSummary): boolean {
    if (a.archived || !KEEP_CURRENT_FROM.has(a.status)) return false;
    // Its work went to a PR opened before it: that PR's branch is not this one, nothing here lands.
    if (a.pushedTo) return false;
    if (a.mergeConflict || a.prFix || this.autoFixBusy.has(a.id) || this.landingBusy.has(a.id) || this.autoMergeBusy.has(a.id)) return false;
    if (this.inLandingBatch?.(a.id)) return false;
    const v = a.verification?.state;
    if (v === 'checking' || v === 'reviewing' || v === 'fixing') return false;
    return !(a.pr && (a.pr.state === 'merged' || a.pr.state === 'closed'));
  }

  /**
   * What the branch lands on: `origin/<base>` when it goes through a pull request (one is open, or
   * landing opens one on Verified), else the local `<base>` the main checkout merges into. Falls back to
   * whichever of the two exists.
   */
  private async landsOn(a: AgentSummary, p: Project): Promise<{ ref: string; sha: string; label: string } | undefined> {
    const label = (a.baseRef ?? '').replace(/^origin\//, '');
    if (!label || label === 'HEAD' || !isSafeRef(label)) return undefined;
    const git = new Git({ cwd: p.path });
    const settings = this.o.settings.get();
    const prOpen = a.pr && (a.pr.state === 'open' || a.pr.state === 'draft');
    // Local landing with "and push" (ADR 0038 amendment 2026-12-10): work lands on `<remote>/<base>`, never the
    // project folder's branch, so that is what keeping current merges in and what landed notices name.
    if (!prOpen && landingModeOf(settings, a.projectId) === 'merge_main' && settings.agents.landing.localMerge?.[a.projectId]?.push === true) {
      const name = await landingRemote(git, label);
      const sha = name ? await git.revParse(`refs/remotes/${name}/${label}`) : undefined;
      return name && sha ? { ref: `${name}/${label}`, sha, label } : undefined;
    }
    const [local, remote] = await Promise.all([git.revParse(`refs/heads/${label}`), git.revParse(`refs/remotes/origin/${label}`)]);
    const viaPr = prOpen || landingModeOf(settings, a.projectId) === 'pull_request';
    if (remote && (viaPr || !local)) return { ref: `origin/${label}`, sha: remote, label };
    if (local) return { ref: label, sha: local, label };
    return undefined;
  }

  /**
   * One agent of the keep-current round. In order: the setting is on; the project is trusted; the agent
   * is a branch agent in a worktree of its own that exists, waiting (`waitingToLand`), with nothing
   * uncommitted; its branch is behind what it lands on. Then `git merge-tree` predicts the merge: a
   * conflict merges nothing and sets "Conflicts with main" (with the gate on, the gate sends it as a
   * round); a clean one is merged with `git merge --no-ff` in the worktree, inside the agent's push queue,
   * after checking again that nothing moved. Never a rebase, never a push here.
   *
   * Work that lands on its own (`landsOnItsOwn`, ADR 0038 amendment 2026-12-09) is probed the same way with the
   * setting off: a conflict sets "Conflicts with main" and goes to the agent (`sendBaseConflict`); a clean merge
   * is left for landing (`behind`), except where both sides only added lines (kept both, as with it on).
   *
   * In a project whose How work lands is Merge into main (no open PR) the setting does the same: the merge queue
   * merges main in and checks the merged tree when the branch's turn comes (`mergeMainIntoBranch`), so a merge
   * here would only start a check run that landing throws away (`landingMergesIn`). Conflicts still go at once.
   */
  async keepBranchCurrent(agentId: string): Promise<KeepCurrentOutcome> {
    if (this.closed) return 'skipped';
    const pre = this.o.agents.get(agentId);
    if (!pre || (!this.keepCurrentOn() && !this.landsOnItsOwn(pre))) return 'skipped';
    const sub = await this.landingSubject(agentId);
    if (!sub) return 'skipped';
    // Gate failed work that comes back when main moves is merged up only by its retry (`retryGateFailed`),
    // which merges and checks together: merged here while the retry waits (a plan limit), the head would be
    // in the branch and never checked.
    if (this.gateRetry && comesBackOnMain(sub.a.verification)) return 'skipped';
    const outcome = await this.mergeLandsOn(sub, {
      still: () => {
        const now = this.o.agents.get(agentId);
        return !!now && (this.keepCurrentOn() || this.landsOnItsOwn(now)) && !(this.gateRetry && comesBackOnMain(now.verification));
      },
      // With the setting off, or where the merge queue merges main in and checks it (Merge into main), this round
      // is a probe: a clean merge is landing's to make.
      merge: () => this.keepCurrentOn() && !this.landingMergesIn(this.o.agents.get(agentId) ?? sub.a),
      onConflicts: async (a, isPr) => {
        await this.sendBaseConflict(a.id, { isPr });
      },
      onMerged: (isPr) => this.o.ctx.telemetry?.service.track('branch_kept_current', { outcome: 'merged', pr: isPr, gated: false }),
    });
    if (outcome !== 'behind') this.leftForLanding.delete(agentId);
    else if (this.keepCurrentOn() && this.leftForLanding.get(agentId) !== sub.target.sha) {
      // Counted once per commit of main: the round runs on every fetch.
      this.leftForLanding.set(agentId, sub.target.sha);
      this.o.ctx.telemetry?.service.track('branch_kept_current', { outcome: 'left_for_landing', pr: false, gated: false });
    }
    return outcome;
  }

  /**
   * The merge queue lands the agent's work (How work lands is Merge into main, and no pull request is open for it):
   * it merges main into the branch and checks the merged tree when its turn comes, so keeping it current would only
   * start a check run that landing throws away.
   */
  private landingMergesIn(a: AgentSummary): boolean {
    const prOpen = !!a.pr && (a.pr.state === 'open' || a.pr.state === 'draft');
    return !prOpen && landingModeOf(this.o.settings.get(), a.projectId) === 'merge_main';
  }

  /**
   * "Conflicts with main" (`baseConflict`) goes to the agent: with the gate on, as a gated round (`onBaseConflict`,
   * VerificationService.conflictRound with Ask to resolve › keep-current). True when sent. A send the gate refused
   * for a reason that clears (`BASE_CONFLICT_RETRIED`: a rate limit, the gate or a PR fix busy, its status, a mark
   * left behind) is kept on the conflict (`held`) and tried again by the next round on the same commit, at most
   * `maxRounds` times, then left to the person and said once. Never in a loop: rounds follow the fetch cadence (hard
   * rule 6). With an open PR whose head PR auto-fix already sent its conflicts for, nothing is sent twice.
   */
  async sendBaseConflict(agentId: string, opts: { isPr?: boolean } = {}): Promise<boolean> {
    if (this.closed) return false;
    const a = this.o.agents.get(agentId);
    const bc = a?.baseConflict;
    if (!a || !bc || this.inLandingBatch?.(agentId)) return false;
    const isPr = opts.isPr ?? (!!a.pr && (a.pr.state === 'open' || a.pr.state === 'draft'));
    if (isPr && this.prConflictsSent(a)) return false;
    const r: BaseConflictSend = this.onBaseConflict ? await this.onBaseConflict(agentId).catch((): BaseConflictSend => 'send_failed') : false;
    const track = (outcome: 'conflicts' | 'conflicts_sent' | 'conflicts_held', reason?: BaseConflictHeldReason | 'gave_up') =>
      this.o.ctx.telemetry?.service.track('branch_kept_current', { outcome, pr: isPr, gated: outcome === 'conflicts_sent', ...(reason ? { reason } : {}) });
    if (r === true) {
      if (isPr) this.notePrConflictsSent(agentId);
      track('conflicts_sent');
      this.o.ctx.log.debug('conflicts with main sent to the agent as a gated round', { agent: agentId, pr: isPr });
      return true;
    }
    if (r === false || r === 'off') {
      // The gate does not apply: a person asks (Ask to resolve), counted once per conflict.
      if (!bc.held) track('conflicts');
      this.o.ctx.log.debug('keep current: the branch conflicts with what it lands on', { agent: agentId, gated: false });
      return false;
    }
    // Held: kept on the conflict (Review and the Wall say why), tried again on a later round when it clears.
    const now = this.o.agents.get(agentId);
    const cur = now?.baseConflict;
    if (!now || !cur || cur.targetSha !== bc.targetSha || cur.target !== bc.target) return false;
    const tries = Math.min(100, (cur.held?.tries ?? 0) + 1);
    const max = Math.max(1, this.o.settings.get().agents.verification?.maxRounds ?? 3);
    const gaveUp = BASE_CONFLICT_RETRIED.has(r) && tries >= max;
    const held = { reason: r, tries, ...(gaveUp ? { gaveUp: true as const } : {}), since: cur.held?.since ?? Date.now() };
    this.o.agents.setBaseConflict?.(agentId, { ...cur, held });
    track('conflicts_held', gaveUp ? 'gave_up' : r);
    this.o.ctx.log.debug('conflicts with main not sent to the agent yet', { agent: agentId, reason: r, tries, gaveUp });
    // Said once when it is first held on this commit, and once when oIDE stops trying.
    if (tries === 1 || gaveUp) {
      const line = baseConflictHeldLine({ ...cur, held }, now);
      if (line) this.o.ctx.emit('notify', { level: 'warning', message: line, agentId });
    }
    return false;
  }

  /** PR auto-fix already sent the conflicts of the open PR's current head (`conflicts:<head>` handled). */
  private prConflictsSent(a: AgentSummary): boolean {
    const pr = a.pr;
    if (!pr?.headSha) return false;
    return this.autoFixState(a.id, pr.number).handled.includes(`conflicts:${pr.headSha}`);
  }

  /** The conflicts of the open PR's current head went to the agent here: PR auto-fix does not send them again. */
  private notePrConflictsSent(agentId: string): void {
    const pr = this.o.agents.get(agentId)?.pr;
    if (!pr?.headSha) return;
    const st = this.autoFixState(agentId, pr.number);
    const key = `conflicts:${pr.headSha}`;
    if (st.handled.includes(key)) return;
    st.handled.push(key);
    st.streak.conflicts = Math.min(100, st.streak.conflicts + 1);
    this.saveAutoFix(agentId, st);
  }

  /**
   * Gate failed work comes back when main moves (verification.md): an idle agent whose gate failed for
   * reasons that were not its branch's (`AgentVerification.mainRetry`), on a head of the branch it lands on
   * that the gate has not tried it on, gets that head merged in when the merge is clean (the keep-current
   * path: never a rebase, never a push here, whatever the Keep branches current setting), then the gate
   * runs again from the checks. A conflict merges nothing: "Conflicts with main" with Ask to resolve; under
   * Autopilot the gate sends it as a round. Main that has not moved past the failed work brings nothing back.
   */
  async retryGateFailed(agentId: string): Promise<'started' | 'conflicts' | 'skipped'> {
    const r = this.gateRetry;
    if (this.closed || !r) return 'skipped';
    const pre = this.o.agents.get(agentId)?.verification;
    if (!comesBackOnMain(pre) || !pre?.mainRetry) return 'skipped';
    const sub = await this.landingSubject(agentId);
    if (!sub || !r.wants(agentId, sub.target.sha)) return 'skipped';
    const { a, target } = sub;
    const head = await new Git({ cwd: a.worktreePath! }).revParse('HEAD');
    if (!head) return 'skipped';
    // Main has not moved past the failed work, unless a plan limit or a restart stopped a retry on this head.
    if (await new Git({ cwd: a.worktreePath! }).test(['merge-base', '--is-ancestor', '--end-of-options', target.sha, head], { env: { GIT_OPTIONAL_LOCKS: '0' } })) {
      return pre.mainRetry.again && r.start(agentId, target.sha) ? 'started' : 'skipped';
    }
    const outcome = await this.mergeLandsOn(sub, {
      still: () => r.wants(agentId, target.sha),
      // Under Autopilot, for work that lands on its own, or with Keep branches current on (as that does) the gate
      // sends the conflicts as a round; otherwise a person asks the agent (Ask to resolve).
      onConflicts: async (now) => {
        if (now.autopilot || this.keepCurrentOn() || this.landsOnItsOwn(now)) await this.sendBaseConflict(now.id);
      },
    });
    if (outcome === 'conflicts') {
      r.tried(agentId, target.sha);
      this.o.ctx.log.debug('gate failed work: main moved, but it conflicts', { agent: agentId });
      return 'conflicts';
    }
    if (outcome !== 'merged' && outcome !== 'current') return 'skipped';
    return r.start(agentId, target.sha) ? 'started' : 'skipped';
  }

  /**
   * The agent of a keep-current or gate-failed round, its project and what its branch lands on: a branch
   * agent in a worktree of its own that exists, in a trusted project, waiting (`waitingToLand`).
   */
  private async landingSubject(agentId: string): Promise<{ a: AgentSummary; p: Project; target: { ref: string; sha: string; label: string } } | undefined> {
    let a = this.o.agents.get(agentId);
    if (!a?.branch || !a.worktreePath || !a.baseRef) return undefined;
    // "Resolving merge conflicts" left behind by a turn that never submitted holds the round back for good: dropped first.
    if (a.mergeConflict && this.o.projects.get(a.projectId)?.trusted && (await this.dropStaleConflict(agentId, a.pr))) a = this.o.agents.get(agentId);
    if (!a?.branch || !a.worktreePath || !a.baseRef) return undefined;
    const p = this.o.projects.get(a.projectId);
    // SEC-03: nothing runs on its own in a project the user has not trusted.
    if (!p?.trusted || samePath(a.worktreePath, p.path) || !existsSync(a.worktreePath)) return undefined;
    if (!this.waitingToLand(a)) return undefined;
    const target = await this.landsOn(a, p);
    return target ? { a, p, target } : undefined;
  }

  /**
   * Merge what the branch lands on into the agent's worktree when `git merge-tree` says it is clean, after
   * checking again inside the agent's push queue that nothing moved (and `still()`). A conflict merges
   * nothing and sets "Conflicts with main"; `onConflicts` runs once per new conflict, and again on a later
   * round while its send is held for a reason that clears (`held`, within its bound). `merge()` false makes the
   * round a probe: a clean merge is not made (`behind`). Never a rebase.
   */
  private async mergeLandsOn(
    sub: { a: AgentSummary; p: Project; target: { ref: string; sha: string; label: string } },
    hooks: { still(): boolean; merge?(): boolean; onConflicts(a: AgentSummary, isPr: boolean): Promise<void>; onMerged?(isPr: boolean): void },
  ): Promise<KeepCurrentOutcome> {
    const { a, p, target } = sub;
    const worktree = a.worktreePath!;
    const git = new Git({ cwd: worktree });
    const env = { GIT_OPTIONAL_LOCKS: '0' };
    const head = await git.revParse('HEAD');
    if (!head) return 'skipped';
    if (await git.test(['merge-base', '--is-ancestor', '--end-of-options', target.sha, head], { env })) {
      this.o.agents.setBaseConflict?.(a.id, undefined);
      return 'current';
    }
    // Uncommitted work (the agent's or a person's) is never merged over.
    if (await this.hasLocalChanges(worktree)) return 'skipped';
    const f = await this.mergeTree(git, head, target.sha);
    if (!f) return 'skipped';
    const isPr = !!a.pr && (a.pr.state === 'open' || a.pr.state === 'draft');
    if (f.conflicts) {
      const known = a.baseConflict;
      const fresh = !known || known.targetSha !== target.sha || known.target !== target.ref;
      // Every conflicted hunk only added lines on both sides: keep both and let the gate check it, no agent turn.
      if (fresh && this.keepBothOn(p.id)) {
        if (f.binary.length || f.submodules.length) this.trackKeepBoth('needs_agent', 0);
        else {
          const auto = await this.keepBothInBranch(a, worktree, head, target, hooks);
          if (auto !== 'needs_agent') return auto;
        }
      }
      // A send held on this commit stays held (and counted) until it goes or oIDE stops trying.
      const held = fresh ? undefined : known?.held;
      this.o.agents.setBaseConflict?.(a.id, { target: target.ref, targetSha: target.sha, files: f.files.slice(0, 1000), binary: f.binary, submodules: f.submodules, at: Date.now(), ...(held ? { held } : {}) });
      if (fresh) {
        this.noteConflicts(p.id, f.files, false);
        await hooks.onConflicts(a, isPr);
      } else if (held && !held.gaveUp && BASE_CONFLICT_RETRIED.has(held.reason)) {
        await hooks.onConflicts(this.o.agents.get(a.id) ?? a, isPr);
      }
      return 'conflicts';
    }
    if (hooks.merge && !hooks.merge()) {
      // A probe: the merge would be clean, so nothing conflicts any more; landing merges it when it lands.
      if (a.baseConflict) this.o.agents.setBaseConflict?.(a.id, undefined);
      return 'behind';
    }
    return this.serialPush(a.id, async (): Promise<KeepCurrentOutcome> => {
      // Still the same waiting agent on the same commit, with nothing uncommitted, right before the merge.
      const now = this.o.agents.get(a.id);
      if (this.closed || !now || !this.waitingToLand(now) || !hooks.still()) return 'skipped';
      if ((await git.revParse('HEAD')) !== head || (await this.hasLocalChanges(worktree))) return 'skipped';
      const title = now.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
      const message = `Merge ${target.ref} into ${now.branch ?? a.branch}${title ? `\n\n${AGENT_TRAILER}: ${title}` : ''}`;
      const r = await gitMergeLocal(worktree, target.sha, { message, autoStash: false });
      if (!r.ok) {
        // git found a conflict merge-tree did not (or something was in the way): the merge was aborted.
        if (r.conflicts.length) this.o.agents.setBaseConflict?.(a.id, { target: target.ref, targetSha: target.sha, files: r.conflicts.slice(0, 1000), binary: [], submodules: [], at: Date.now() });
        this.o.ctx.log.debug('keep current: merge not done', { agent: a.id, conflicts: r.conflicts.length, error: r.error });
        return r.conflicts.length ? 'conflicts' : 'skipped';
      }
      this.o.agents.setBaseConflict?.(a.id, undefined);
      this.keptCurrent.add(a.id);
      hooks.onMerged?.(isPr);
      this.o.ctx.log.debug('keep current: merged what the branch lands on', { agent: a.id });
      this.changed(p.id);
      void this.settleDiff(a.id).catch(() => undefined);
      try {
        this.onKeptCurrent?.(a.id);
      } catch {}
      return 'merged';
    });
  }

  /** Settings › Projects › Resolve conflicts where both sides only added lines (on unless turned off for the project). */
  private keepBothOn(projectId: string): boolean {
    return this.o.settings.get().agents.landing?.keepBoth?.[projectId] !== false;
  }

  private trackKeepBoth(outcome: 'resolved' | 'needs_agent', hunks: number): void {
    this.o.ctx.telemetry?.service.track('merge_conflict_auto', { outcome, hunks: countBucket(hunks) });
  }

  /** Conflict hotspots (Usage › Flow): the files of one conflict, kept locally for 30 days. */
  private noteConflicts(projectId: string, files: readonly string[], keptBoth: boolean): void {
    try {
      noteConflictFiles(this.o.store.ui.kv, projectId, files, keptBoth, Date.now());
    } catch (err) {
      this.o.ctx.log.debug('could not note conflicted files', { error: (err as Error).message });
    }
  }

  /**
   * Merge `sha` (what the branch lands on, `label`) into the agent's worktree, resolving conflicts where both
   * sides only added lines by keeping both (ADR 0038 amendment 2026-12-02). Resolved: the merge is committed
   * with the agent trailer, Review gets "Resolved by oIDE: kept both sides" (`keptBoth`) and it is counted.
   * Anything else: the merge is aborted and the worktree is as before (`needs_agent`). The caller holds the
   * agent's push queue and made sure nothing is uncommitted.
   */
  private async mergeKeepingBoth(a: AgentSummary, worktree: string, sha: string, label: string): Promise<KeepBothResult> {
    const title = a.title.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
    const branch = (a.branch ?? '').replace(/^refs\/heads\//, '');
    const r = await mergeKeepingBothSides(worktree, sha, { message: `Merge ${label} into ${branch}`, trailers: title ? [`${AGENT_TRAILER}: ${title}`] : [] });
    if (r.outcome === 'resolved') {
      this.o.agents.setKeptBoth?.(a.id, { target: label, targetSha: sha, sha: r.sha, files: r.files.slice(0, 100).map((f) => ({ path: f.path, hunks: f.hunks, shown: f.shown })), at: Date.now() });
      this.noteConflicts(a.projectId, r.files.map((f) => f.path), true);
      this.trackKeepBoth('resolved', r.hunks);
      this.o.ctx.log.debug('kept both sides of conflicts that only added lines', { agent: a.id, files: r.files.length, hunks: r.hunks });
    } else if (r.outcome === 'needs_agent') {
      this.trackKeepBoth('needs_agent', r.hunks);
      this.o.ctx.log.debug('conflicts need the agent', { agent: a.id, reason: r.reason, files: r.conflicts.length, error: r.error });
    }
    return r;
  }

  /**
   * Keep branches current, conflicts found: in the agent's push queue, after checking again that nothing
   * moved, try keeping both sides. Resolved (or git merged it cleanly after all): `merged`, and re-verify on
   * its own runs the gate on the merged tree (checks in full; a failing check is a normal round).
   */
  private keepBothInBranch(
    a: AgentSummary,
    worktree: string,
    head: string,
    target: { ref: string; sha: string },
    hooks: { still(): boolean; ready?(now: AgentSummary): boolean },
  ): Promise<KeepCurrentOutcome | 'needs_agent'> {
    return this.serialPush(a.id, async (): Promise<KeepCurrentOutcome | 'needs_agent'> => {
      const now = this.o.agents.get(a.id);
      // The gate's pre-flight holds the agent itself (its own `ready`); keep-current wants it waiting to land.
      if (this.closed || !now || !(hooks.ready ?? ((x: AgentSummary) => this.waitingToLand(x)))(now) || !hooks.still() || !this.keepBothOn(now.projectId)) return 'skipped';
      if ((await new Git({ cwd: worktree }).revParse('HEAD')) !== head || (await this.hasLocalChanges(worktree))) return 'skipped';
      const r = await this.mergeKeepingBoth(now, worktree, target.sha, target.ref);
      if (r.outcome === 'needs_agent') return 'needs_agent';
      this.o.agents.setBaseConflict?.(a.id, undefined);
      this.keptCurrent.add(a.id);
      this.changed(now.projectId);
      void this.settleDiff(a.id).catch(() => undefined);
      try {
        this.onKeptCurrent?.(a.id);
      } catch {}
      return 'merged';
    });
  }

  // ---------------------------------------------------------------- gate pre-flight

  /**
   * The verification gate's pre-flight (verification.md, "Pre-flight"), read-only: is the agent's HEAD behind
   * what its branch lands on (`landsOn`), and would merging that in conflict (`git merge-tree`, no checkout
   * touched)? Undefined when there is nothing to look at (not a branch agent in a worktree of its own, an
   * untrusted project, nothing it lands on). Throws when git cannot tell (an unknown ref, git older than 2.38):
   * the gate then runs its checks as before.
   */
  async baseConflictPreflight(agentId: string): Promise<BaseConflictPreflight | undefined> {
    const a = this.o.agents.get(agentId);
    if (!a?.branch || !a.worktreePath || !a.baseRef) return undefined;
    const p = this.o.projects.get(a.projectId);
    if (!p?.trusted || samePath(a.worktreePath, p.path) || !existsSync(a.worktreePath)) return undefined;
    const target = await this.landsOn(a, p);
    if (!target) return undefined;
    const git = new Git({ cwd: a.worktreePath });
    const head = await git.revParse('HEAD');
    if (!head) throw new Error('HEAD could not be read');
    const none = { conflicts: false, files: [], binary: [], submodules: [] };
    if (await git.test(['merge-base', '--is-ancestor', '--end-of-options', target.sha, head], { env: { GIT_OPTIONAL_LOCKS: '0' } })) return { behind: false, ...none, target: { ref: target.ref, sha: target.sha } };
    const f = await this.mergeTree(git, head, target.sha);
    if (!f) throw new Error('git merge-tree could not predict the merge');
    return { behind: true, ...f, files: f.files.slice(0, 1000), target: { ref: target.ref, sha: target.sha }, head };
  }

  /**
   * The head of what the agent's branch lands on now (`landsOn`), undefined when there is none. Cheap (two rev-parses):
   * the gate compares it with the head its pass's pre-flight saw before it looks again (verification.md).
   */
  async landingSha(agentId: string): Promise<string | undefined> {
    const a = this.o.agents.get(agentId);
    const p = a && this.o.projects.get(a.projectId);
    return a && p ? (await this.landsOn(a, p))?.sha : undefined;
  }

  /**
   * Read-only: the pre-flight predicted conflicts (`pf`), and keeping both sides would resolve every one of them
   * (Resolve conflicts where both sides only added lines on, no binary or submodule conflict, every hunk add/add:
   * `keepBothWouldResolve`). The gate asks it while the checks run, so it never merges: landing keeps both later.
   */
  async preflightKeepsBoth(agentId: string, pf: BaseConflictPreflight): Promise<boolean> {
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !pf.target || !pf.head || !this.keepBothOn(a.projectId) || pf.binary.length || pf.submodules.length) return false;
    return keepBothWouldResolve(a.worktreePath, pf.head, pf.target.sha);
  }

  /**
   * The pre-flight predicted conflicts (`pf`): where every conflicted hunk only added lines on both sides and
   * Resolve conflicts where both sides only added lines is on, keep both now (`keepBothInBranch`, in the agent's
   * push queue, HEAD unchanged and nothing uncommitted): `kept_both`, and the gate runs its checks on the merged
   * tree. Otherwise "Conflicts with main" (`baseConflict`) is set for the gate to send (`askToResolve`
   * 'keep-current'): `needs_agent`. Nothing is sent here.
   */
  async preflightConflicts(agentId: string, pf: BaseConflictPreflight): Promise<'kept_both' | 'needs_agent'> {
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !pf.target || !pf.head) throw new Error('nothing to resolve');
    const target = pf.target;
    if (this.keepBothOn(a.projectId)) {
      if (pf.binary.length || pf.submodules.length) this.trackKeepBoth('needs_agent', 0);
      else {
        const r = await this.keepBothInBranch(a, a.worktreePath, pf.head, target, { still: () => !this.closed, ready: (now) => !now.archived && KEEP_CURRENT_FROM.has(now.status) });
        if (r === 'merged') return 'kept_both';
      }
    }
    this.markPreflightConflicts(agentId, pf);
    return 'needs_agent';
  }

  /**
   * "Conflicts with main" (`baseConflict`) from the pre-flight's prediction `pf`, for the gate to send (`askToResolve`
   * 'keep-current'). Nothing is merged: the gate calls it while the checks may still run on the worktree.
   */
  markPreflightConflicts(agentId: string, pf: BaseConflictPreflight): void {
    const a = this.o.agents.get(agentId);
    const target = pf.target;
    if (!a || !target) throw new Error('nothing to mark');
    this.o.agents.setBaseConflict?.(agentId, { target: target.ref, targetSha: target.sha, files: pf.files.slice(0, 1000), binary: pf.binary, submodules: pf.submodules, at: Date.now() });
    this.noteConflicts(a.projectId, pf.files, false);
  }

  /**
   * The verification gate reached Verified again (core's onVerified): a branch that got main merged in
   * (or its conflicts with main sent) is pushed to its open pull request, on the verified worktree only.
   * When the project lands as a pull request (How work lands), landing pushes it instead (`autoOpenPr`).
   */
  pushKeptCurrent(agentId: string): Promise<'pushed' | 'skipped' | 'failed'> {
    if (this.closed || !this.keptCurrent.has(agentId)) return Promise.resolve('skipped');
    return this.track(() => this.pushKeptCurrentNow(agentId));
  }

  private async pushKeptCurrentNow(agentId: string): Promise<'pushed' | 'skipped' | 'failed'> {
    const a = this.o.agents.get(agentId);
    if (a && landingModeOf(this.o.settings.get(), a.projectId) === 'pull_request') {
      this.keptCurrent.delete(agentId);
      return 'skipped';
    }
    if (!a || !this.landing) return 'skipped';
    const pr = a.pr;
    if (!pr || (pr.state !== 'open' && pr.state !== 'draft')) {
      this.keptCurrent.delete(agentId);
      return 'skipped';
    }
    if (a.verification?.state !== 'verified') return 'skipped';
    if (await this.landing.needsPerson(agentId).catch(() => true)) return 'skipped';
    if (await this.cardClosed(agentId)) return 'skipped';
    const fp = await this.landing.verified(agentId).catch(() => undefined);
    if (!fp) return 'skipped';
    this.keptCurrent.delete(agentId);
    try {
      const r = await this.serialPush(agentId, () => this.pushToPrNow(agentId, () => this.stillVerified(agentId, fp)));
      this.o.ctx.log.debug('keep current: pushed the verified branch to its PR', { agent: agentId, pushed: r.pushed });
      return r.pushed || r.committed ? 'pushed' : 'skipped';
    } catch (err) {
      if (err instanceof LandingChanged) return 'skipped';
      this.o.ctx.emit('notify', { level: 'warning', message: `oIDE could not push ${a.title}'s branch, now current with ${a.baseRef ?? 'main'}, to PR #${pr.number}: ${(err as Error).message}`, agentId });
      return 'failed';
    }
  }

  /**
   * Commit the worktree's uncommitted files on the agent's behalf (Oide-Agent trailer), subject from
   * the agent's latest review summary. Returns whether there was anything to commit.
   */
  private async commitPending(a: AgentSummary, worktree: string, fallback: string, before: string): Promise<boolean> {
    if (!(await this.hasLocalChanges(worktree))) return false;
    const subject = (a.review?.summary ?? '').split(/\r?\n/)[0]!.trim().slice(0, 72) || `${a.title}: ${fallback}`;
    try {
      await gitCommit(worktree, { message: subject, agent: a.title });
    } catch (err) {
      throw new IpcError(`Could not commit the worktree's uncommitted changes before ${before}: ${(err as Error).message}`, 'git_failed');
    }
    // A background refresh that read the worktree mid-commit (tracked diff before, untracked list after)
    // counts the just-committed files as gone. Recount now, so the archive and Review see the whole change.
    await this.settleDiff(a.id);
    return true;
  }

  private async hasLocalChanges(worktree: string): Promise<boolean> {
    const out = await new Git({ cwd: worktree }).out(['status', '--porcelain', '-z', '--untracked-files=all'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
    return out.length > 0;
  }

  /**
   * Cleanup may only delete a worktree whose branch is in main (`into`: the main checkout's HEAD, or the commit local
   * landing moved the target to) and which holds no other changes.
   */
  private async fullyMerged(main: string, worktree: string, branch: string, into = 'HEAD'): Promise<boolean> {
    try {
      const inMain = await new Git({ cwd: main }).test(['merge-base', '--is-ancestor', '--end-of-options', branch, into]);
      return inMain && !(existsSync(worktree) && (await this.hasLocalChanges(worktree)));
    } catch {
      return false;
    }
  }

  /**
   * Settings › Agents › Clean up worktrees, for an agent archived as done or by hand (AgentsService.archiveAgent calls
   * this right after the archive): its worktree goes in the background ("Right away") or at a start 7 days on.
   * Merged agents come through Merge, landing and a merged PR here; Discard keeps its dialog's choice.
   */
  noteArchived(s: AgentSummary, reason: 'completed' | 'archived-by-user'): void {
    if (!this.ownsWorktree(s)) return;
    if (this.markForCleanup(s.id, reason) === 'right-away') this.cleanUpInBackground(s.id);
  }

  /** A worktree of the agent's own: not the project folder, not an artifact folder. */
  private ownsWorktree(s: Pick<AgentSummary, 'projectId' | 'worktreePath' | 'workIn'>): boolean {
    const p = this.o.projects.get(s.projectId);
    return !!p && !!s.worktreePath && s.workIn !== 'artifact-folder' && !samePath(s.worktreePath, p.path);
  }

  /** Stamp the cleanup key (archive time and reason) unless cleanup is off; returns the setting. */
  private markForCleanup(agentId: string, reason: CleanupReason): 'right-away' | 'after-7-days' | 'never' {
    const cleanup = this.o.settings.get().agents.cleanup;
    if (cleanup !== 'never') this.o.store.ui.kv.set(CLEANUP_KEY(agentId), { at: Date.now(), reason } satisfies CleanupEntry);
    return cleanup;
  }

  /**
   * A worktree delete decided already (AgentsService.archiveAgent with its folder, reviewer and retrieval cleanup):
   * stamped before the delete starts, whatever Settings › Agents › Clean up worktrees says, and kept until the folder
   * is gone (`clearCleanup`), so a delete that fails or a quit interrupts is retried by the background sweep.
   */
  markDecided(agentId: string, reason: CleanupReason = 'completed'): void {
    this.o.store.ui.kv.set(CLEANUP_KEY(agentId), { at: Date.now(), reason, decided: true } satisfies CleanupEntry);
  }

  /** The folder is gone (or handed to the warm pool): nothing left to retry. */
  clearCleanup(agentId: string): void {
    this.dropCleanup(agentId);
  }

  /**
   * Reviewer and retrieval cleanup of an agent archived already: a decided delete, through the sweep's own path (key
   * first, cleared once the folder is gone). A failure is logged and left to the background sweep; never throws. True
   * when the folder went (or went to the warm pool).
   */
  async deleteDecided(agentId: string): Promise<boolean> {
    this.markDecided(agentId);
    try {
      const outcome = await this.track(() => this.cleanUpNow(agentId, 'right_away', Date.now()));
      return outcome === 'removed' || outcome === 'recycled';
    } catch (err) {
      this.o.ctx.log.warn('worktree delete failed; the background sweep tries again', err instanceof Error ? err.message : err);
      return false;
    }
  }

  private cleanupEntry(agentId: string): CleanupEntry | undefined {
    const v = this.o.store.ui.kv.get<unknown>(CLEANUP_KEY(agentId));
    if (v && typeof v === 'object') {
      const { at, reason, decided, tries, nextAt } = v as Partial<CleanupEntry>;
      if (typeof at === 'number' && CLEANUP_REASONS.includes(reason as CleanupReason)) {
        return { at, reason: reason as CleanupReason, ...(decided === true ? { decided } : {}), ...(typeof tries === 'number' ? { tries } : {}), ...(typeof nextAt === 'number' ? { nextAt } : {}) };
      }
    }
    const legacy = this.o.store.ui.kv.get<unknown>(`${LEGACY_MERGED_PREFIX}${agentId}`);
    return typeof legacy === 'number' ? { at: legacy, reason: 'merged' } : undefined;
  }

  private dropCleanup(agentId: string): void {
    this.o.store.ui.kv.delete(CLEANUP_KEY(agentId));
    this.o.store.ui.kv.delete(`${LEGACY_MERGED_PREFIX}${agentId}`);
  }

  /**
   * Clean up "Right away": delete the archived agent's worktree in the background (the agent row is updated and
   * `agents.archived` emitted when the folder is gone). The cleanup key stays until the delete settles, so a quit
   * or a failure mid-delete is finished by the sweep (the next cleanup tick, or the next start). Called right after
   * the archive.
   */
  private cleanUpInBackground(agentId: string): void {
    void this.track(() => this.cleanUpNow(agentId, 'right_away', Date.now())).catch((err: unknown) => this.o.ctx.log.warn('worktree cleanup after the archive failed; the background sweep tries again', err));
  }

  /**
   * Delete one archived agent's worktree, never losing work: a worktree with uncommitted or untracked (not ignored)
   * files is kept, as is a locked one or one another agent works in; its branch is kept with its commits unless they
   * are all in the main checkout. A decided delete (`markDecided`) skips those checks but the busy one, as the archive
   * that decided it did. The cleanup key goes once this settles; when the delete throws it is kept, with its try count
   * and backoff, for the sweep. Undefined when there was nothing of this agent's to delete (back on the Wall, deleted
   * already, no worktree of its own), or its cleanup is running already (that one settles the key).
   */
  private async cleanUpNow(agentId: string, when: 'right_away' | 'after_7_days', now: number): Promise<CleanupOutcome | undefined> {
    if (this.cleaning.has(agentId)) return undefined;
    this.cleaning.add(agentId);
    try {
      return await this.cleanUpOnce(agentId, when, now);
    } finally {
      this.cleaning.delete(agentId);
    }
  }

  private async cleanUpOnce(agentId: string, when: 'right_away' | 'after_7_days', now: number): Promise<CleanupOutcome | undefined> {
    const entry = this.cleanupEntry(agentId);
    const reason = entry?.reason ?? 'merged';
    const decided = entry?.decided === true;
    const row = this.o.store.agents.get(agentId);
    const s = row?.summary;
    const p = row ? this.o.projects.get(row.projectId) : undefined;
    const wt = s?.worktreePath;
    // Stamped before the archive, and the archive is still running (killing the process, deleting the folder): the key
    // is that archive's, kept for it whatever it ends with. Unarchive drops the key of an agent put back on the Wall.
    if (!s?.archived && this.o.agents.get(agentId)) return undefined;
    // A decided delete may be an artifact agent's scratch folder; never the project folder itself.
    const ours = !!row && !!s && !!wt && (decided ? !(p && samePath(wt, p.path)) : !!p && this.ownsWorktree({ ...s, projectId: row.projectId }));
    if (!row || !s?.archived || s.archived.worktreeRemoved || !wt || !ours) {
      this.dropCleanup(agentId);
      return undefined;
    }
    // Settings' cleanup is counted; a decided delete is the archive's own (its failures are `worktree_delete_failed`).
    const track = (outcome: CleanupOutcome) => {
      if (!decided) this.o.ctx.telemetry?.service.track('worktree_cleanup', { reason: CLEANUP_REASON_PROP[reason], when, outcome });
    };
    const busy = this.o.agents.list().some((a) => a.id !== agentId && a.worktreePath && samePath(a.worktreePath, wt));
    if (existsSync(wt)) {
      if (busy || (!decided && p && (await this.worktreeLocked(p.path, wt)))) {
        this.o.ctx.log.debug('worktree cleanup: the worktree is locked or another agent works in it, so it is kept', { agent: agentId });
        this.dropCleanup(agentId);
        return undefined;
      }
      if (!decided && (await this.hasLocalChanges(wt).catch(() => true))) {
        this.o.ctx.log.warn('worktree cleanup: the worktree has uncommitted changes, so it is kept', { agent: agentId });
        this.dropCleanup(agentId);
        track('kept_uncommitted');
        return 'kept_uncommitted';
      }
    }
    // Unmerged commits stay on their branch (`oide/<slug>`); one whose commits are all in main goes with the folder.
    // A decided delete takes its branch as the archive would have.
    const deleteBranch = decided ? undefined : !!s.branch && !!p && (await this.fullyMerged(p.path, wt, s.branch));
    const tries = entry?.tries ?? 0;
    let removed: boolean | 'recycled';
    try {
      removed = await this.o.removeWorktreeOf(agentId, { archivedOnly: true, ...(deleteBranch !== undefined ? { deleteBranch } : {}) });
    } catch (err) {
      // Kept for the sweep: a file held open (Windows) or a busy disk clears up later. Counted once, not per retry.
      if (tries === 0) track('failed');
      const still = this.cleanupEntry(agentId);
      if (still) this.o.store.ui.kv.set(CLEANUP_KEY(agentId), { ...still, tries: tries + 1, nextAt: now + cleanupBackoffMs(tries + 1) } satisfies CleanupEntry);
      throw err;
    }
    this.dropCleanup(agentId);
    if (!removed) return undefined;
    const outcome = removed === 'recycled' ? 'recycled' : 'removed';
    track(outcome);
    if (tries > 0) this.o.ctx.telemetry?.service.track('worktree_delete_retried_ok', { attempts: countBucket(tries + 1), source: 'sweep' });
    return outcome;
  }

  private async worktreeLocked(projectPath: string, worktree: string): Promise<boolean> {
    try {
      return (await this.o.worktrees.list(projectPath)).some((w) => samePath(w.path, worktree) && w.locked);
    } catch {
      // git could not list the worktrees: leave this one alone until the next start.
      return true;
    }
  }

  /**
   * The archived-agent sweep: at start (core, in the background) and on every cleanup tick (CleanupScheduler, every
   * 5 minutes, `dueOnly`), tracked for dispose, one run at a time. Archived agents (merged, done, archived by hand, a
   * merged PR) archived more than 7 days ago lose their worktree (cleanup "After 7 days", no restart needed); with
   * "Right away", a delete that a quit or a failure interrupted is finished. Decided deletes (`markDecided`) are
   * finished whatever the setting. Only for agents still archived (one put back on the Wall keeps its worktree). A
   * delete that failed waits out its backoff on a tick (`dueOnly`); the start-up sweep tries it at once. Keys an older
   * version wrote for merged agents (`merged:<id>`) count as `merged`.
   */
  sweepArchived(now = Date.now(), opts: { dueOnly?: boolean; start?: boolean } = {}): Promise<string[]> {
    // Before anything else, and before the first await: no archive can have started yet at this point of the start.
    if (opts.start) this.dropStaleKeys();
    return this.sweepArchivedOnce(now, opts.dueOnly === true);
  }

  /**
   * At start, right after agents are restored and before anything can archive one (the window, Autopilot, the reviewer
   * recovery): the keys of archives a quit cut short go (`dropStaleKeys`). The start-up sweep itself runs later, in the
   * background (services/startup-cleanup.ts), when an archive may already be running.
   */
  dropStaleCleanupKeys(): void {
    this.dropStaleKeys();
  }

  private sweepArchivedOnce(now: number, dueOnly: boolean): Promise<string[]> {
    if (this.sweeping) return this.sweeping;
    const p = this.track(() => this.sweepArchivedNow(now, dueOnly)).finally(() => {
      if (this.sweeping === p) this.sweeping = undefined;
    });
    this.sweeping = p;
    return p;
  }

  /**
   * At start: a key whose agent is back on the Wall and not archived belongs to an archive a quit or a crash cut short.
   * The person may now keep that worktree (Discard with "Keep the folder", Clean up Never), so the key goes: a
   * `decided` key would otherwise delete the folder, uncommitted work included, at the next archive.
   */
  private dropStaleKeys(): void {
    for (const key of this.o.store.ui.kv.keys().filter((k) => k.startsWith(CLEANUP_PREFIX) || k.startsWith(LEGACY_MERGED_PREFIX))) {
      const agentId = key.slice((key.startsWith(CLEANUP_PREFIX) ? CLEANUP_PREFIX : LEGACY_MERGED_PREFIX).length);
      if (this.o.agents.get(agentId) && !this.o.store.agents.get(agentId)?.summary?.archived) this.dropCleanup(agentId);
    }
  }

  /**
   * An archive that keeps the folder (AgentsService.archiveAgent without `deleteWorktree`): a `decided` key left from an
   * earlier archive that never finished must not delete it. A Clean up worktrees key (stamped by Merge just before) stays.
   */
  dropDecided(agentId: string): void {
    if (this.cleanupEntry(agentId)?.decided) this.dropCleanup(agentId);
  }

  private async sweepArchivedNow(now: number, dueOnly: boolean): Promise<string[]> {
    const cleanup = this.o.settings.get().agents.cleanup;
    const kv = this.o.store.ui.kv;
    // An upgrade: what the old version left to delete is not lost.
    if (cleanup !== 'never') {
      for (const key of kv.keys().filter((k) => k.startsWith(LEGACY_MERGED_PREFIX))) {
        const agentId = key.slice(LEGACY_MERGED_PREFIX.length);
        const at = kv.get<unknown>(key);
        if (!kv.get<unknown>(CLEANUP_KEY(agentId))) kv.set(CLEANUP_KEY(agentId), { at: typeof at === 'number' ? at : now, reason: 'merged' } satisfies CleanupEntry);
        kv.delete(key);
      }
    }
    const rightAway = cleanup === 'right-away';
    const keep = rightAway ? 0 : 7 * DAY;
    const removed: string[] = [];
    for (const key of kv.keys().filter((k) => k.startsWith(CLEANUP_PREFIX))) {
      if (this.closed) break;
      const agentId = key.slice(CLEANUP_PREFIX.length);
      const entry = this.cleanupEntry(agentId);
      if (!entry?.decided) {
        if (cleanup === 'never') continue;
        if (entry && now - entry.at < keep) continue;
      }
      if (dueOnly && entry?.nextAt !== undefined && entry.nextAt > now) continue;
      try {
        const outcome = await this.cleanUpNow(agentId, rightAway ? 'right_away' : 'after_7_days', now);
        if (outcome === 'removed' || outcome === 'recycled') removed.push(agentId);
      } catch (err) {
        this.o.ctx.log.warn('worktree cleanup failed; the background sweep tries again', err);
      }
    }
    return removed;
  }

  /**
   * Push the branch and open a PR. Idempotent: when the branch already has an open or draft PR
   * (opened before, or outside oIDE), that one is returned (`existing: true`) instead of failing.
   */
  openPr(
    agentId: string,
    title?: string,
    body?: string,
  ): Promise<{ url: string; number?: number; state?: 'open' | 'draft' | 'merged' | 'closed'; existing?: boolean; draft?: 'agent' | 'template' | 'plain' | 'given' }> {
    // One at a time per agent with Push to PR (both commit and push in the worktree).
    return this.serialPush(agentId, () => this.openPrNow(agentId, title, body));
  }

  /**
   * `beforeCommit` (landing): asked right before anything is committed or pushed; false throws
   * `LandingChanged` and nothing is published.
   */
  private async openPrNow(agentId: string, title?: string, body?: string, beforeCommit?: () => Promise<boolean>): Promise<Awaited<ReturnType<GitService['openPr']>>> {
    const a = this.agent(agentId);
    if (!a.branch || !a.worktreePath) throw new IpcError('This agent has no branch to open a pull request for.', 'conflict');
    if (!(await this.gh.available())) throw new IpcError('The GitHub CLI (gh) is not installed or not signed in.', 'unavailable');
    const cwd = a.worktreePath;
    const branch = a.branch;
    const existing = async () => {
      const r = await this.gh.prLookup(cwd, branch);
      const pr = toAgentPr(r.pr, Date.now());
      return pr && (pr.state === 'open' || pr.state === 'draft') ? pr : undefined;
    };
    const known = await existing();
    // Review shows (and Merge merges) the worktree's uncommitted files too, so the PR gets them:
    // committed first on the agent's behalf, never under a working agent, never in the project folder.
    // With a PR already open, a working agent's files wait for Push to PR: its commits still go up.
    const ownWorktree = existsSync(cwd) && !samePath(cwd, this.project(a.projectId).path);
    const working = ownWorktree && (await this.workingWithChanges(a, cwd));
    if (working && !known) this.refuseWorking(a, 'Open the pull request');
    if (beforeCommit && !(await beforeCommit())) throw new LandingChanged();
    if (ownWorktree && !working) await this.commitPending(a, cwd, 'uncommitted work', 'opening the pull request');
    // New commits still go up, so the existing PR shows them.
    await this.pushBranch(a, cwd, branch, ownWorktree);
    if (known) return this.notePr(a, known, true);
    const base = a.baseRef && !/^[0-9a-f]{40}$/.test(a.baseRef) ? a.baseRef.replace(/^origin\//, '') : undefined;
    // The card the agent works on came from a GitHub issue in this repository: the PR closes it.
    const closesIssue = await this.closesIssue(a, cwd);
    const draft = title?.trim()
      ? { title: title.trim(), body: closesIssue ? withClosesLine(body ?? '', closesIssue) : (body ?? ''), source: 'given' as const }
      : await this.draftPr(a, cwd, branch, closesIssue);
    let created: { url: string } | undefined;
    try {
      created = await this.gh.prCreate(cwd, { title: draft.title, body: draft.body, head: branch, ...(base ? { base } : {}) });
    } catch (err) {
      // A PR appeared in between (or gh's lookup missed it): "a pull request for branch … already exists".
      const again = /already exists/i.test((err as Error).message) ? await existing() : undefined;
      if (again) return this.notePr(a, again, true);
      throw new IpcError((err as Error).message, 'git_failed');
    }
    if (!created) throw new IpcError('The GitHub CLI (gh) is not available.', 'unavailable');
    try {
      this.onPrOpened?.(agentId);
    } catch {}
    const number = Number(/\/pull\/(\d+)/.exec(created.url)?.[1]);
    // Opened through oIDE for this agent: the only PRs auto-merge through the forge may ask about.
    if (number > 0) this.o.store.ui.kv.set(OPENED_KEY(a.id), { number });
    const pr = (await existing()) ?? (number > 0 ? { number, url: created.url, state: 'open' as const, checkedAt: Date.now() } : undefined);
    if (!pr) {
      this.prCache.delete(prKey(a.projectId, branch));
      this.changed(a.projectId);
      return { ...created, draft: draft.source };
    }
    return { ...this.notePr(a, pr, false), draft: draft.source };
  }

  /**
   * "Push to PR": follow-up work after the pull request was opened goes up to that same PR. Uncommitted
   * files are committed first (Oide-Agent trailer), then the branch is pushed. Never opens a PR; a branch
   * without an open or draft one is refused (`conflict`) so the caller offers Open pull request instead.
   */
  pushToPr(agentId: string): Promise<{ url: string; number: number; state: 'open' | 'draft'; committed: boolean; pushed: number }> {
    return this.serialPush(agentId, () => this.pushToPrNow(agentId));
  }

  private async pushToPrNow(agentId: string, beforeCommit?: () => Promise<boolean>): Promise<Awaited<ReturnType<GitService['pushToPr']>>> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) throw new IpcError('This agent has no branch of its own to push to a pull request.', 'conflict');
    if (!existsSync(a.worktreePath)) throw new IpcError("This agent's worktree was deleted, so there is nothing to push.", 'conflict');
    const cwd = a.worktreePath;
    const branch = a.branch;
    // The PR main already knows (watcher, Open pull request); else ask gh, e.g. for a PR opened outside oIDE.
    let pr = a.pr && (a.pr.state === 'open' || a.pr.state === 'draft') ? a.pr : undefined;
    if (!pr && (await this.gh.available().catch(() => false))) {
      const found = toAgentPr((await this.gh.prLookup(cwd, branch).catch(() => ({ pr: undefined }))).pr, Date.now());
      if (found && (found.state === 'open' || found.state === 'draft')) pr = found;
    }
    if (!pr) throw new IpcError('This branch has no open pull request to push to. Open a pull request first.', 'conflict');
    await this.refuseWhileWorking(a, cwd, 'Push to the pull request');
    if (beforeCommit && !(await beforeCommit())) throw new LandingChanged();
    const committed = await this.commitPending(a, cwd, 'follow-up changes', 'pushing');
    const before: { unpushed?: number } = await pushState(cwd, branch).catch(() => ({}));
    await this.pushBranch(a, cwd, branch, true);
    // Never pushed before (the PR head was pushed from elsewhere): count what the branch adds to its base.
    const pushed = before.unpushed ?? (await this.commitsOnBranch(cwd, a.baseRef));
    this.notePr(a, pr, true);
    return { url: pr.url, number: pr.number, state: pr.state === 'draft' ? 'draft' : 'open', committed, pushed };
  }

  /** The agent is starting, running or waiting on a permission, with uncommitted files in its worktree. */
  private async workingWithChanges(a: AgentSummary, worktree: string): Promise<boolean> {
    const status = this.o.agents.get(a.id)?.status ?? a.status;
    return LIVE.has(status) && (await this.hasLocalChanges(worktree));
  }

  private refuseWorking(a: AgentSummary, what: string): never {
    throw new IpcError(`${a.title} is still working. ${what} once it stops or submits for review.`, 'conflict');
  }

  /** Committing under a working agent could race its own git commands (index.lock) and catch half-written files. */
  private async refuseWhileWorking(a: AgentSummary, worktree: string, what: string): Promise<void> {
    if (await this.workingWithChanges(a, worktree)) this.refuseWorking(a, what);
  }

  /** Open pull request and Push to PR of one agent (commit, merge, push), one at a time. */
  private readonly pushLocks = new Map<string, Promise<unknown>>();

  /**
   * Run `fn` after any earlier push of the same agent: a manual Push to PR and the auto-fix push never commit or merge
   * at once. `afterPushes` for services that change the agent's worktree themselves (worktree-pool.ts).
   */
  afterPushes<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    return this.serialPush(agentId, fn);
  }

  private serialPush<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.pushLocks.get(agentId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.pushLocks.set(agentId, run);
    const release = () => {
      if (this.pushLocks.get(agentId) === run) this.pushLocks.delete(agentId);
    };
    run.then(release, release);
    return run;
  }

  /**
   * Push the agent's branch (sets the upstream). When the remote branch moved since (a commit made
   * on GitHub, "Update branch", a co-author's push), git refuses: its commits are merged into the
   * worktree (never a rebase, never a force-push) and the push is tried once more. Only in the agent's
   * own worktree and while the agent is not working; a conflict changes nothing and is reported.
   */
  private async pushBranch(a: AgentSummary, cwd: string, branch: string, mayMerge: boolean): Promise<void> {
    try {
      await gitPush(cwd, { branch, setUpstream: true });
      return;
    } catch (err) {
      const message = (err as Error).message;
      if (!mayMerge || !isPushRejected(err)) throw new IpcError(message, 'git_failed');
      const status = this.o.agents.get(a.id)?.status ?? a.status;
      if (LIVE.has(status)) throw new IpcError(`${message} ${a.title} is still working, so oIDE did not merge them; push again once it stops.`, 'conflict');
    }
    const remote = await pushRemote(cwd, branch);
    let r: Awaited<ReturnType<typeof mergeRemoteBranch>>;
    try {
      r = await mergeRemoteBranch(cwd, remote, branch, { agent: a.title });
    } catch (err) {
      throw new IpcError(`The branch on ${remote} has new commits and oIDE could not take them in: ${(err as Error).message}`, 'git_failed');
    }
    if (!r.ok) {
      const files = r.conflicts.slice(0, 5).join(', ') + (r.conflicts.length > 5 ? `, and ${r.conflicts.length - 5} more` : '');
      throw new IpcError(`The branch on ${remote} has new commits that conflict with this worktree (${files}). Nothing was pushed or changed.`, 'conflict');
    }
    this.o.ctx.log.debug('remote branch moved; merged it before pushing', { agent: a.id, merged: r.merged });
    await this.settleDiff(a.id);
    await this.remote(() => gitPush(cwd, { branch, setUpstream: true }));
  }

  /** Commits on HEAD since the base. */
  private async commitsOnBranch(cwd: string, baseRef?: string): Promise<number> {
    if (!baseRef) return 0;
    const out = await new Git({ cwd }).out(['rev-list', '--count', `${baseRef}..HEAD`, '--']).catch(() => '0');
    return Number(out.trim()) || 0;
  }

  /**
   * Title and body that follow the project's own conventions: the agent's draft from
   * submit_for_review when it gave one, else the project's PR template filled with the review
   * summary and checks, with a Conventional Commits title when the project uses them.
   */
  private async draftPr(a: AgentSummary, cwd: string, branch: string, closesIssue?: number): Promise<{ title: string; body: string; source: 'agent' | 'template' | 'plain' }> {
    const baseRef = a.baseRef ?? '';
    const [conventions, commits] = await Promise.all([
      readPrConventions(cwd, { baseRef }).catch(() => ({ conventional: false })),
      baseRef ? branchSubjects(cwd, baseRef, branch) : Promise.resolve([]),
    ]);
    return composePr({
      title: a.title,
      summary: a.review?.summary ?? '',
      checks: a.review?.checks ?? [],
      ...(a.review?.pr ? { agentDraft: a.review.pr } : {}),
      conventions,
      commits,
      ...(closesIssue ? { closesIssue } : {}),
    });
  }

  /**
   * The number of the GitHub issue the agent's board card was imported from (`issueLink`, set by core),
   * when that issue is in the repository gh opens the pull request in (host, owner and name); else
   * undefined. Never fails the PR: any error means no `Closes` line.
   */
  private async closesIssue(a: AgentSummary, cwd: string): Promise<number | undefined> {
    if (!this.issueLink) return undefined;
    try {
      const url = await this.issueLink(a);
      const ref = url ? parseIssueUrl(url) : undefined;
      if (!ref) return undefined;
      const repo = await this.gh.repoView(cwd);
      return repo && sameRepo(ref, repo) ? ref.number : undefined;
    } catch (err) {
      this.o.ctx.log.debug('could not tell which issue the pull request closes', (err as Error).message);
      return undefined;
    }
  }

  /** After a push: the PR's head moved, so its old CI checks are stale and new ones are about to start. */
  private notePr(a: AgentSummary, pr: NonNullable<AgentSummary['pr']>, existing: boolean) {
    const { checks: _stale, ...fresh } = pr;
    this.o.agents.setPr?.(a.id, fresh);
    this.prs.noteKnown(a.id);
    this.prs.expectChecks(a.id);
    if (a.branch) this.prCache.delete(prKey(a.projectId, a.branch));
    this.changed(a.projectId);
    return { url: pr.url, number: pr.number, state: pr.state, existing };
  }

  /** The PR (found by the agent's branch name) holds the agent's branch, rather than being an older agent's on a reused name. */
  private async prHolds(a: AgentSummary, pr: { headSha?: string; number?: number }): Promise<boolean> {
    const p = this.o.projects.get(a.projectId);
    if (!p || !a.branch) return false;
    return prHoldsBranch(p.path, { branch: a.branch, prHead: pr.headSha, prNumber: pr.number ?? 0 }).catch(() => false);
  }

  /** `prHolds` for the worktrees list, which may run often: the verdict is kept 5 minutes (as the PR itself). */
  private async prHeldCached(a: AgentSummary, pr: PrInfo): Promise<boolean> {
    const key = `${a.id}\0${pr.number ?? ''}\0${pr.headSha ?? ''}`;
    const hit = this.prHeld.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.holds;
    const holds = await this.prHolds(a, pr);
    if (this.prHeld.size > 500) this.prHeld.clear();
    this.prHeld.set(key, { at: Date.now(), holds });
    return holds;
  }

  /**
   * The agent's PR was merged on the forge: archive it (reason `merged`, the PR's merge commit), as a
   * merge inside oIDE does. Worktree cleanup follows Settings, but never deletes uncommitted work.
   */
  private async archiveForMergedPr(a: AgentSummary, pr: NonNullable<AgentSummary['pr']>): Promise<void> {
    if (!this.o.agents.get(a.id)) return;
    // As Merge does: the delete follows Settings after the archive, in the background; uncommitted work keeps it.
    const cleanup = this.ownsWorktree(a) ? this.markForCleanup(a.id, 'pr-merged') : 'never';
    await this.o.archiveMerged(a.id, { ...(pr.mergeCommit ? { mergeCommit: pr.mergeCommit } : {}), deleteWorktree: false });
    if (cleanup === 'right-away') this.cleanUpInBackground(a.id);
    this.o.ctx.emit('notify', { level: 'info', message: `PR #${pr.number} merged · ${a.title} archived`, agentId: a.id });
    this.changed(a.projectId);
  }

  // ---------------------------------------------------------------- PR auto-fix

  /** Per agent, persisted: the PR, problems already handed over (`kind:headSha`) and fixes sent in a row. */
  private autoFixState(agentId: string, pr: number): AutoFixState {
    const raw = this.o.store.ui.kv.get<Partial<AutoFixState>>(AUTOFIX_KEY(agentId));
    const fresh: AutoFixState = { pr, handled: [], streak: { conflicts: 0, ci: 0 } };
    if (!raw || typeof raw !== 'object' || raw.pr !== pr) return fresh;
    const handled = Array.isArray(raw.handled) ? raw.handled.filter((k): k is string => typeof k === 'string').slice(-AUTOFIX_HANDLED_MAX) : [];
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(100, Math.floor(v)) : 0);
    return { pr, handled, streak: { conflicts: n(raw.streak?.conflicts), ci: n(raw.streak?.ci) } };
  }

  private saveAutoFix(agentId: string, st: AutoFixState): void {
    this.o.store.ui.kv.set(AUTOFIX_KEY(agentId), { ...st, handled: st.handled.slice(-AUTOFIX_HANDLED_MAX) });
  }

  /**
   * PR auto-fix (Settings › Agents › Fix pull requests), after every PR lookup: when the agent's open
   * PR conflicts with its base on GitHub, or its CI failed, and the agent is not busy, send it the
   * problem (a `merge-conflicts` or `ci-failure` message from oIDE; a stopped agent is resumed under
   * Max running). Once per problem and PR head commit, at most MAX_AUTO_FIXES of a kind in a row; then
   * the PR is left to the user with a notification. Conflicts go first: CI on a conflicting PR may not run.
   */
  async autoFixPr(a: AgentSummary, pr: NonNullable<AgentSummary['pr']>): Promise<void> {
    if (this.closed) return;
    const cur = this.o.agents.get(a.id);
    if (!cur) return;
    if (pr.state !== 'open' && pr.state !== 'draft') {
      if (cur.prFix) this.o.agents.setPrFix?.(a.id, undefined);
      if (cur.prFixHeld) this.o.agents.setPrFixHeld?.(a.id, undefined);
      this.o.store.ui.kv.delete(AUTOFIX_KEY(a.id));
      return;
    }
    const st = this.autoFixState(a.id, pr.number);
    let dirty = false;
    // A problem that cleared resets its count; a fix in flight for it is over.
    const conflictsGone = pr.mergeable === 'mergeable';
    const ciGone = pr.checks?.state === 'success';
    if (conflictsGone && st.streak.conflicts) [st.streak.conflicts, dirty] = [0, true];
    if (ciGone && st.streak.ci) [st.streak.ci, dirty] = [0, true];
    // Never under a working agent (its fix still gets pushed when it submits); a fix left hanging (no
    // run since, e.g. after a restart) is dropped after AUTOFIX_STALE_MS.
    const fixGone = cur.prFix && ((cur.prFix.kind === 'conflicts' && conflictsGone) || (cur.prFix.kind === 'ci' && ciGone));
    const fixStale = cur.prFix && Date.now() - cur.prFix.sentAt > AUTOFIX_STALE_MS;
    if (cur.prFix && !cur.prFix.submitted && !WORKING.has(cur.status) && (fixGone || fixStale)) {
      this.o.agents.setPrFix?.(a.id, undefined);
      this.fixWorking.delete(a.id);
    }
    // So is "Resolving merge conflicts" left behind (a turn that ended without a submit before a restart):
    // otherwise it holds PR auto-fix, keep-current and auto-merge back for good.
    if (cur.mergeConflict) await this.dropStaleConflict(a.id, pr);
    /** Why a conflicting PR's conflicts could not be sent this time (Autopilot agents: said once per head, shown in Review). */
    let held: PrFixHeldReason | undefined;
    let heldKind: AutoFixKind | undefined;
    try {
      const want = this.o.settings.get().agents.autoFixPrs;
      const kind: AutoFixKind | undefined = pr.mergeable === 'conflicting' && want.conflicts ? 'conflicts' : pr.checks?.state === 'failure' && want.ci ? 'ci' : undefined;
      if (!kind || !pr.headSha) return;
      heldKind = kind;
      // CI failed only on jobs that produced no result about the code (no runner, cancelled by another
      // job's failure): no agent turn, one comment on the PR per head; a person reruns from the checks.
      if (kind === 'ci' && ciOnlyNotRun(pr.checks)) {
        if (await this.noteCiNotRun(a.id, cur, pr, st)) dirty = true;
        return;
      }
      const now = this.o.agents.get(a.id) ?? cur;
      const key = `${kind}:${pr.headSha}`;
      // Held only when this head would be sent otherwise: one already sent (or given up on, or past the
      // allowance) has nothing to say about why it was not.
      const hold = (reason: PrFixHeldReason) => void (!st.handled.includes(key) && st.streak[kind] < MAX_AUTO_FIXES && (held = reason));
      // A fix on its way, or the agent works (it is looked at again once it stops): nothing is stuck.
      if (now.prFix || this.autoFixBusy.has(a.id) || WORKING.has(now.status)) return;
      // Being checked to land with others: looked at again once that is over.
      if (this.inLandingBatch?.(a.id)) return;
      // Over its budget per card (ADR 0039): it waits for the person; oIDE sends it nothing.
      if (budgetHeld(now)) return hold('budget');
      // Resolving conflicts oIDE sent it (not stale: dropped above when it is).
      if (now.mergeConflict) return;
      if (!AUTOFIX_FROM.has(now.status)) return hold('status');
      // Never in the middle of the verification gate: its checks and reviewer run on this work.
      if (this.prGate?.(a.id) === 'wait') return hold('gate');
      const p = this.o.projects.get(now.projectId);
      if (!p?.trusted || !now.branch || !now.worktreePath || samePath(now.worktreePath, p.path) || !existsSync(now.worktreePath)) return;
      if (now.resumeBlocked) return hold('resume_blocked');
      if (st.handled.includes(key)) return;
      if (st.streak[kind] >= MAX_AUTO_FIXES) {
        // Given up on this head: said once.
        st.handled.push(key);
        dirty = true;
        const what = kind === 'ci' ? 'CI is still failing' : 'it still conflicts with its base';
        this.o.ctx.emit('notify', { level: 'warning', message: `PR #${pr.number}: ${what} after ${MAX_AUTO_FIXES} fixes by ${now.title}. Over to you.`, agentId: a.id });
        this.o.ctx.telemetry?.service.track('pr_autofix', { kind, outcome: 'gave_up', attempt: countBucket(st.streak[kind]) });
        return;
      }
      if (!this.o.agents.send) return;
      this.autoFixBusy.add(a.id);
      try {
        const msg = kind === 'ci' ? this.ciFailureMessage(pr) : await this.prConflictsMessage(now, pr);
        // Not marked handled until sent: e.g. `origin/<base>` not fetched yet is tried again next lookup.
        if (!msg) return;
        await this.o.agents.send(a.id, msg);
        st.handled.push(key);
        dirty = true;
        st.streak[kind]++;
        this.fixWorking.delete(a.id);
        this.o.agents.setPrFix?.(a.id, { kind, pr: pr.number, headSha: pr.headSha, sentAt: Date.now(), attempt: st.streak[kind], submitted: false });
        this.o.ctx.emit('notify', { level: 'info', message: `PR #${pr.number}: ${kind === 'ci' ? 'CI failed' : 'merge conflicts'}. ${now.title} is fixing it.`, agentId: a.id });
        this.o.ctx.telemetry?.service.track('pr_autofix', { kind, outcome: 'sent', attempt: countBucket(st.streak[kind]) });
        this.o.ctx.log.debug('PR problem sent to the agent', { agent: a.id, kind, attempt: st.streak[kind] });
      } finally {
        this.autoFixBusy.delete(a.id);
      }
    } finally {
      if (this.noteHeld(a.id, pr, heldKind === 'conflicts' ? held : undefined, st)) dirty = true;
      if (dirty) this.saveAutoFix(a.id, st);
    }
  }

  /**
   * A conflicting PR whose conflicts PR auto-fix could not send to an Autopilot agent: why, once per PR head
   * and reason (a debug line, a notification, `pr_autofix` `held`), and on the agent for Review while it lasts.
   * Anything else clears what Review shows. True when `st` changed.
   */
  private noteHeld(agentId: string, pr: AgentPrInfo, reason: PrFixHeldReason | undefined, st: AutoFixState): boolean {
    const a = this.o.agents.get(agentId);
    if (!a) return false;
    if (!reason || !a.autopilot || !pr.headSha) {
      if (a.prFixHeld) this.o.agents.setPrFixHeld?.(agentId, undefined);
      return false;
    }
    const held = { pr: pr.number, headSha: pr.headSha, ...(pr.baseBranch ? { base: pr.baseBranch } : {}), reason, since: Date.now() };
    const same = a.prFixHeld && a.prFixHeld.pr === held.pr && a.prFixHeld.headSha === held.headSha && a.prFixHeld.reason === reason;
    if (!same) this.o.agents.setPrFixHeld?.(agentId, held);
    const key = `held-${reason}:${pr.headSha}`;
    if (st.handled.includes(key)) return false;
    st.handled.push(key);
    this.o.ctx.log.debug('PR conflicts not sent to the agent', { agent: agentId, reason });
    this.o.ctx.emit('notify', { level: 'warning', message: prFixHeldLine(held, a), agentId });
    this.o.ctx.telemetry?.service.track('pr_autofix', { kind: 'conflicts', outcome: 'held', attempt: countBucket(st.streak.conflicts), reason });
    return true;
  }

  /**
   * "Resolving merge conflicts" (`mergeConflict`) left behind: dropped when the agent is not working on them
   * (nor are they on their way to it) and either the conflicts are gone (its PR merges cleanly, or `git
   * merge-tree` of its HEAD and the commit it was sent is clean) or the mark is older than AUTOFIX_STALE_MS with
   * no run since. PR auto-fix, the keep-current round and the gate can then send the conflicts again. True
   * when it was dropped.
   */
  private async dropStaleConflict(agentId: string, pr?: AgentPrInfo): Promise<boolean> {
    const a = this.o.agents.get(agentId);
    const mc = a?.mergeConflict;
    if (!a || !mc || CONFLICT_PENDING.has(a.status) || this.conflictWorking.get(agentId) === mc.sentAt) return false;
    // A PR that merges cleanly says so only once the send had time to reach the agent (its status moves on).
    const age = Date.now() - mc.sentAt;
    let why: 'gone' | 'stale' | undefined = pr?.mergeable === 'mergeable' && age > CONFLICT_SETTLE_MS ? 'gone' : age > AUTOFIX_STALE_MS ? 'stale' : undefined;
    // SEC-03: no git runs on its own in a project the user has not trusted.
    if (!why && a.worktreePath && existsSync(a.worktreePath) && this.o.projects.get(a.projectId)?.trusted) {
      const git = new Git({ cwd: a.worktreePath });
      const head = await git.revParse('HEAD').catch(() => undefined);
      const f = head ? await this.mergeTree(git, head, mc.targetSha) : undefined;
      if (f && !f.conflicts) why = 'gone';
    }
    // Still the same mark on an idle agent after the awaits.
    const now = this.o.agents.get(agentId);
    if (!why || !now?.mergeConflict || now.mergeConflict.sentAt !== mc.sentAt || CONFLICT_PENDING.has(now.status)) return false;
    this.o.agents.setMergeConflict?.(agentId, undefined);
    this.conflictWorking.delete(agentId);
    this.o.ctx.log.debug('merge conflicts oIDE sent: dropped a mark left behind', { agent: agentId, why });
    return true;
  }

  /** Only the code failures: checks that never ran or were cancelled by another job's failure are left out. */
  private ciFailureMessage(pr: NonNullable<AgentSummary['pr']>): CiFailureMessage | undefined {
    if (!pr.headSha) return undefined;
    const notRun = new Set((pr.checks?.notRun ?? []).map((n) => n.name));
    const failed = (pr.checks?.failing ?? []).filter((f) => !notRun.has(f.name)).slice(0, 20);
    return { kind: 'ci-failure', pr: pr.number, url: pr.url, headSha: pr.headSha, failed, failedCount: Math.max(failed.length, (pr.checks?.failed ?? 0) - notRun.size) };
  }

  /**
   * The PR watcher's sorter (before the PR is stored): which failed checks produced no result about the
   * code, from the GitHub Actions jobs behind them (`GhCli.ciNotRun`). Read once per PR head and set of
   * failed checks; trusted projects only (the watcher polls nothing else).
   */
  private async sortCi(a: AgentSummary, pr: AgentPrInfo): Promise<AgentPrInfo> {
    const c = pr.checks;
    const p = this.o.projects.get(a.projectId);
    if (!c || c.state !== 'failure' || !c.failing?.length || !pr.headSha || !p?.trusted || !a.worktreePath || !existsSync(a.worktreePath)) return pr;
    const key = `${pr.number}:${pr.headSha}:${c.failed}:${c.failing.map((f) => f.url ?? f.name).join('|')}`;
    let hit = this.ciSorted.get(a.id);
    if (hit?.key !== key) {
      hit = { key, notRun: await this.gh.ciNotRun(a.worktreePath, c) };
      this.ciSorted.set(a.id, hit);
      if (hit.notRun.length) this.o.ctx.log.debug('PR CI failures that produced no result', { agent: a.id, notRun: hit.notRun.length, failed: c.failed });
    }
    return hit.notRun.length ? { ...pr, checks: { ...c, notRun: hit.notRun.map((n) => ({ ...n })) } } : pr;
  }

  /**
   * CI failed only on jobs that never ran or were cancelled by another job's failure: no agent turn. Once
   * per PR head: one comment on the PR ("CI did not run …") and a notification. True when `st` changed.
   */
  private async noteCiNotRun(agentId: string, a: AgentSummary, pr: NonNullable<AgentSummary['pr']>, st: AutoFixState): Promise<boolean> {
    const key = `ci-not-run:${pr.headSha}`;
    if (st.handled.includes(key)) return false;
    const p = this.o.projects.get(a.projectId);
    if (!p?.trusted || !a.worktreePath || !existsSync(a.worktreePath)) return false;
    st.handled.push(key);
    const notRun = pr.checks?.notRun ?? [];
    await this.gh
      .prComment(a.worktreePath, pr.number, ciNotRunComment(notRun, pr.headSha))
      .catch((err: unknown) => this.o.ctx.log.warn('could not comment on the PR that its CI did not run', agentId, (err as Error).message));
    const noRunner = notRun.some((n) => n.reason === 'no-runner');
    this.o.ctx.emit('notify', {
      level: 'warning',
      message: `PR #${pr.number}: CI did not run${noRunner ? ' (no runner)' : ''}. Nothing for ${a.title} to fix; rerun the jobs from the PR's checks.`,
      agentId,
    });
    this.o.ctx.telemetry?.service.track('pr_autofix', { kind: 'ci', outcome: 'not_run', attempt: countBucket(0) });
    return true;
  }

  /** The PR's conflicts with `origin/<base>`, predicted with `git merge-tree` in the worktree (files may be empty). */
  private async prConflictsMessage(a: AgentSummary, pr: NonNullable<AgentSummary['pr']>): Promise<MergeConflictsMessage | undefined> {
    const base = pr.baseBranch ?? (a.baseRef && !/^[0-9a-f]{40}$/.test(a.baseRef) ? a.baseRef.replace(/^origin\//, '') : undefined);
    if (!base || !isSafeRef(base) || !a.worktreePath || !a.branch) return undefined;
    const git = new Git({ cwd: a.worktreePath });
    const ref = `origin/${base}`;
    // GitHub reports the conflict against its base as it is now; the local `origin/<base>` is only as
    // fresh as the last fetch (or never, with auto-fetch off). Bring it up to date first, best effort
    // and short: PR lookups wait on this, one agent after another. Skipped right after a project fetch.
    const fetchedAt = this.lastFetchAt.get(a.projectId) ?? 0;
    if (Date.now() - fetchedAt > BASE_FRESH_MS) {
      await git
        .run(['fetch', '--quiet', '--end-of-options', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], { timeoutMs: 30_000 })
        .catch((err: unknown) => this.o.ctx.log.debug('could not fetch the PR base before predicting conflicts', { agent: a.id, error: (err as Error).message }));
    }
    const sha = await git.revParse(ref).catch(() => undefined);
    if (!sha) return undefined;
    let files: string[] = [];
    let binary: string[] = [];
    let submodules: string[] = [];
    try {
      const r = await git.run(['merge-tree', '--write-tree', '-z', sha, 'HEAD'], { okExitCodes: [0, 1] });
      if (r.exitCode === 1) ({ files, binary, submodules } = parseMergeTree(r.stdout));
    } catch {
      // git older than 2.38: the agent's own `git merge` lists the files.
    }
    return { kind: 'merge-conflicts', target: ref, targetSha: sha, mergeRef: ref, fetchFirst: true, files: files.slice(0, 1000), binary, submodules, pr: pr.number };
  }

  /**
   * Every agent summary (AgentsService): a PR fix whose agent submitted for review is pushed to the PR
   * once the agent stops working; one that ended without a submit is dropped (the user takes over).
   */
  noteSummary(s: AgentSummary): void {
    this.noteConflictTurn(s);
    // Auto-merge oIDE asked for, and the agent works again or left Verified: turned off now, not at the
    // next PR lookup (autoMergePr checks everything again; one at a time per agent).
    const am = s.pr?.autoMerge;
    if (s.pr && am?.on && am.byOide && !this.closed && !this.autoMergeBusy.has(s.id) && (WORKING.has(s.status) || s.prFix || s.verification?.state !== 'verified')) {
      void this.autoMergePr(s, s.pr);
    }
    const fix = s.prFix;
    if (!fix || this.closed) return;
    if (WORKING.has(s.status)) {
      this.fixWorking.add(s.id);
      return;
    }
    if (!FIX_OVER.has(s.status) || this.autoFixBusy.has(s.id)) return;
    if (fix.submitted) {
      // The verification gate checks the fix first; a failed gate leaves the push to the user. A conflict
      // fix goes up once its checks passed, without waiting for the reviewer (VerificationService.prPush).
      const gate = this.prGate?.(s.id, fix.kind) ?? 'push';
      if (gate === 'wait') return;
      if (gate === 'hand-over') {
        this.fixWorking.delete(s.id);
        this.o.agents.setPrFix?.(s.id, undefined);
        this.o.ctx.emit('notify', { level: 'warning', message: `${s.title}'s ${fix.kind === 'ci' ? 'CI fix' : 'conflict fix'} did not pass verification, so oIDE did not push it to PR #${fix.pr}. Over to you.`, agentId: s.id });
        this.o.ctx.telemetry?.service.track('pr_autofix', { kind: fix.kind, outcome: 'gave_up', attempt: countBucket(fix.attempt) });
        return;
      }
      void this.track(() => this.pushPrFix(s.id));
      return;
    }
    if (!this.fixWorking.has(s.id)) return;
    this.fixWorking.delete(s.id);
    this.o.agents.setPrFix?.(s.id, undefined);
    this.o.ctx.log.debug('PR fix ended without a submit; left to the user', { agent: s.id, kind: fix.kind });
  }

  /**
   * Merge conflicts oIDE sent (`mergeConflict`): the reducer drops them on submit_for_review. A turn that had
   * them and ended without a submit (stopped, an error, a budget, the agent just stopping) drops them here, as
   * an unsubmitted PR fix is: the next PR lookup (or keep-current round) sends the conflicts again, within
   * MAX_AUTO_FIXES. Never while it works, and never before it was seen working on these conflicts.
   */
  private noteConflictTurn(s: AgentSummary): void {
    const mc = s.mergeConflict;
    if (!mc) {
      this.conflictWorking.delete(s.id);
      return;
    }
    if (this.closed) return;
    if (WORKING.has(s.status)) {
      this.conflictWorking.set(s.id, mc.sentAt);
      return;
    }
    if (!CONFLICT_OVER.has(s.status) || this.conflictWorking.get(s.id) !== mc.sentAt) return;
    this.conflictWorking.delete(s.id);
    this.o.agents.setMergeConflict?.(s.id, undefined);
    // Conflicts with main the keep-current round (or the gate's round) sent: "Conflicts with main" again for
    // the same commit, so the next round knows them and sends nothing until main moves; a person can Ask
    // to resolve. Without it every round would send the same conflicts again, with no bound.
    if (this.baseSent.get(s.id) === mc.sentAt) {
      this.baseSent.delete(s.id);
      this.o.agents.setBaseConflict?.(s.id, { target: mc.target, targetSha: mc.targetSha, files: mc.files, binary: [], submodules: [], at: Date.now() });
    }
    this.o.ctx.log.debug('merge conflicts oIDE sent: the turn ended without a submit', { agent: s.id });
  }

  /** The agent called submit_for_review: its PR fix (if any) is pushed once it stops working. */
  notePrFixSubmitted(agentId: string): void {
    const a = this.o.agents.get(agentId);
    if (!a?.prFix || a.prFix.submitted) return;
    this.o.agents.setPrFix?.(agentId, { ...a.prFix, submitted: true });
  }

  /** Push the agent's fix to its PR (Push to PR: commits leftovers, never force-pushes). */
  private async pushPrFix(agentId: string): Promise<void> {
    const a = this.o.agents.get(agentId);
    const fix = a?.prFix;
    if (!a || !fix || this.autoFixBusy.has(agentId)) return;
    this.autoFixBusy.add(agentId);
    this.fixWorking.delete(agentId);
    const what = fix.kind === 'ci' ? 'CI fix' : 'conflict fix';
    // Before the gate's Verified (a conflict fix ahead of its reviewer, or no gate at all), nothing
    // stood between the fix and paths that always need a person (ADR 0035): never pushed on its own.
    const verified = a.verification?.state === 'verified';
    try {
      if (!verified && this.landing && (await this.landing.needsPerson(agentId).catch(() => true))) {
        this.o.agents.setPrFix?.(agentId, undefined);
        this.o.ctx.emit('notify', { level: 'warning', message: `${a.title}'s ${what} changes paths that always need a person, so oIDE did not push it to PR #${fix.pr}. Over to you.`, agentId });
        this.o.ctx.telemetry?.service.track('pr_autofix', { kind: fix.kind, outcome: 'gave_up', attempt: countBucket(fix.attempt) });
        return;
      }
      const r = await this.pushToPr(agentId);
      this.o.agents.setPrFix?.(agentId, undefined);
      this.o.ctx.emit('notify', {
        level: 'info',
        message: r.pushed || r.committed ? `Pushed ${a.title}'s ${what} to PR #${r.number}` : `${a.title} found nothing to change for PR #${r.number}`,
        agentId,
      });
      this.o.ctx.telemetry?.service.track('pr_autofix', { kind: fix.kind, outcome: 'pushed', attempt: countBucket(fix.attempt), verified });
    } catch (err) {
      this.o.agents.setPrFix?.(agentId, undefined);
      this.o.ctx.emit('notify', { level: 'warning', message: `Could not push ${a.title}'s ${what} to PR #${fix.pr}: ${(err as Error).message}`, agentId });
      this.o.ctx.telemetry?.service.track('pr_autofix', { kind: fix.kind, outcome: 'push_failed', attempt: countBucket(fix.attempt) });
    } finally {
      this.autoFixBusy.delete(agentId);
    }
  }

  // ---------------------------------------------------------------- landing (ADR 0038)

  private landingHandled(agentId: string): string[] {
    const raw = this.o.store.ui.kv.get<{ handled?: unknown }>(LANDING_KEY(agentId));
    return raw && typeof raw === 'object' && Array.isArray(raw.handled) ? raw.handled.filter((k): k is string => typeof k === 'string').slice(-LANDING_HANDLED_MAX) : [];
  }

  private forgetHandled(agentId: string, fp: string): void {
    const handled = this.landingHandled(agentId).filter((k) => k !== fp);
    this.o.store.ui.kv.set(LANDING_KEY(agentId), { handled });
  }

  /** A PR page for a toast's View: only what main's external-link allow-list would open anyway. */
  private viewUrl(url: string | undefined): { url: string } | Record<string, never> {
    return url && isAllowedExternalUrl(url) ? { url } : {};
  }

  /**
   * Settings › Projects › How work lands › Pull request (`agents.landing.mode[projectId]: 'pull_request'`):
   * called by the verification gate when an agent reaches Verified. In order: that is the project's mode; the project is
   * trusted; the agent is a branch agent with a worktree of its own that exists, not working, its
   * verification `verified`; its work needs no person; the worktree still matches what was verified;
   * `gh` and a remote are there (else nothing, silently); this fingerprint was not handled before. Then
   * the same path as the buttons: Open pull request when the branch has none, Push to PR when an open
   * one lacks work, each checking again inside the push queue, right before it commits, that the worktree
   * is still the verified one. A failure is said once (the fingerprint is recorded first) and the buttons
   * stay. Never a draft, never a PR a person closed, never under a PR fix (auto-fix pushes that itself).
   */
  autoOpenPr(a: AgentSummary): Promise<AutoOpenOutcome> {
    if (this.closed) return Promise.resolve('skipped');
    // Tracked: dispose() waits for a commit or push in flight (worktree locks on Windows).
    return this.track(() => this.autoOpenPrNow(a));
  }

  private async autoOpenPrNow(a: AgentSummary): Promise<AutoOpenOutcome> {
    if (this.closed || !this.landing) return 'skipped';
    if (landingModeOf(this.o.settings.get(), a.projectId) !== 'pull_request') return 'skipped';
    const p = this.o.projects.get(a.projectId);
    if (!p?.trusted) return 'skipped';
    const cur = this.o.agents.get(a.id);
    if (!cur || cur.archived || !cur.branch || !cur.worktreePath || samePath(cur.worktreePath, p.path) || !existsSync(cur.worktreePath)) return 'skipped';
    if (WORKING.has(cur.status) || cur.status === 'paused' || cur.mergeConflict || cur.verification?.state !== 'verified') return 'skipped';
    // A PR fix that passed the gate is PR auto-fix's to push (noteSummary), not a new landing.
    if (cur.prFix || this.autoFixBusy.has(a.id)) return 'skipped';
    // It pushed its work to a PR opened before it (asked to fix that one): that PR is where it lands, not a new one.
    if (cur.pushedTo) return 'skipped';
    // A person closed the branch's PR (or it is merged): not reopened behind their back.
    if (cur.pr && (cur.pr.state === 'closed' || cur.pr.state === 'merged')) return 'skipped';
    // One at a time per agent; a Verified that arrives meanwhile is looked at once this one is over.
    if (this.landingBusy.has(a.id)) {
      this.landingAgain.add(a.id);
      return 'skipped';
    }
    this.landingBusy.add(a.id);
    try {
      // Looked at again here: the summary hook may not have seen the push yet.
      if (await this.notePushedTo(a.id).catch(() => undefined)) return 'skipped';
      if (await this.landing.needsPerson(a.id).catch(() => true)) return 'skipped';
      // The person closed the card (Won't do): the work is not wanted, nothing is published.
      if (await this.cardClosed(a.id)) {
        this.o.ctx.log.debug('landing: the card is closed', { agent: a.id });
        this.o.ctx.telemetry?.service.track('board_change_reached_agent', { kind: 'landing_refused', autopilot: !!cur.autopilot });
        return 'skipped';
      }
      const fp = await this.landing.verified(a.id).catch(() => undefined);
      if (!fp) return 'skipped';
      // Without gh or a remote nothing can be published: idle, no toast (Settings says why).
      if (!(await this.prAvailable(a.projectId).catch(() => ({ available: false }))).available) return 'skipped';
      const handled = this.landingHandled(a.id);
      if (handled.includes(fp)) return 'skipped';
      // Still the same agent state after the awaits (a new turn, a person's message, a PR fix).
      const now = this.o.agents.get(a.id);
      if (this.closed || !now?.worktreePath || !now.branch || WORKING.has(now.status) || now.verification?.state !== 'verified' || now.prFix || this.autoFixBusy.has(a.id)) return 'skipped';
      // Recorded before acting: a failure is toasted once, not on every evaluation.
      this.o.store.ui.kv.set(LANDING_KEY(a.id), { handled: [...handled, fp].slice(-LANDING_HANDLED_MAX) });
      const out = await this.landNow(now, now.worktreePath, now.branch, fp);
      // Nothing was published because the work moved on (or the agent went back to work): not handled.
      if (out === 'changed') {
        this.forgetHandled(a.id, fp);
        return 'skipped';
      }
      return out;
    } finally {
      this.landingBusy.delete(a.id);
      if (this.landingAgain.delete(a.id) && !this.closed) {
        const again = this.o.agents.get(a.id);
        if (again) void this.autoOpenPr(again);
      }
    }
  }

  /**
   * Inside the push queue, right before anything is committed or pushed: the agent is not working, is
   * still Verified, and its worktree is still exactly the verified one. A fingerprint that cannot be
   * computed counts as changed.
   */
  private async stillVerified(agentId: string, fp: string): Promise<boolean> {
    if (this.closed) return false;
    const now = this.o.agents.get(agentId);
    if (!now || WORKING.has(now.status) || now.status === 'paused' || now.verification?.state !== 'verified' || now.prFix) return false;
    if (await this.cardClosed(agentId)) return false;
    return (await this.landing?.verified(agentId).catch(() => undefined)) === fp;
  }

  private async landNow(a: AgentSummary, cwd: string, branch: string, fp: string): Promise<AutoOpenOutcome | 'changed'> {
    let open: AgentPrInfo | undefined;
    try {
      open = a.pr && (a.pr.state === 'open' || a.pr.state === 'draft') ? a.pr : undefined;
      if (!open) {
        const found = toAgentPr((await this.gh.prLookup(cwd, branch)).pr, Date.now());
        // A finished PR of an older agent that used the same branch name does not count: open a new one.
        if (found && (found.state === 'closed' || found.state === 'merged') && (await this.prHolds(a, found))) return 'skipped';
        if (found && (found.state === 'open' || found.state === 'draft')) open = found;
      }
      if (open) {
        // The PR already holds all of it: nothing to publish.
        const st: { unpushed?: number; uncommitted?: number } = await pushState(cwd, branch).catch(() => ({}));
        if (st.unpushed === 0 && st.uncommitted === 0) return 'skipped';
        // Checked again right before the commit (after pushToPrNow's own gh lookup).
        const r = await this.serialPush(a.id, () => this.pushToPrNow(a.id, () => this.stillVerified(a.id, fp)));
        if (!r.pushed && !r.committed) return 'skipped';
        this.o.ctx.emit('notify', { level: 'info', message: `Pushed ${a.title}'s verified work to PR #${r.number}`, agentId: a.id, ...this.viewUrl(r.url) });
        this.o.ctx.telemetry?.service.track('pr_auto_opened', { outcome: 'pushed' });
        this.o.ctx.log.debug('landing: pushed verified work to the open PR', { agent: a.id });
        return 'pushed';
      }
      const r = await this.serialPush(a.id, () => this.openPrNow(a.id, undefined, undefined, () => this.stillVerified(a.id, fp)));
      const label = r.number !== undefined ? `PR #${r.number}` : 'a pull request';
      if (r.existing) {
        // A PR appeared in between (opened outside oIDE): the branch went up to it.
        this.o.ctx.emit('notify', { level: 'info', message: `Pushed ${a.title}'s verified work to ${label}`, agentId: a.id, ...this.viewUrl(r.url) });
        this.o.ctx.telemetry?.service.track('pr_auto_opened', { outcome: 'pushed' });
        return 'pushed';
      }
      const pr = this.o.agents.get(a.id)?.pr;
      if (pr && pr.url === r.url) this.o.agents.setPr?.(a.id, { ...pr, openedBy: 'oide' });
      this.o.ctx.emit('notify', { level: 'info', message: `Opened ${label} for ${a.title} (verified)`, agentId: a.id, ...this.viewUrl(r.url) });
      this.o.ctx.telemetry?.service.track('pr_auto_opened', { outcome: 'opened' });
      this.o.ctx.log.debug('landing: opened a PR for verified work', { agent: a.id });
      if (this.landing?.commentOnCard) {
        await this.landing.commentOnCard(a, `oIDE opened ${label} after verification: ${r.url}`).catch((err: unknown) => this.o.ctx.log.warn('landing: could not comment on the board card', (err as Error).message));
      }
      return 'opened';
    } catch (err) {
      if (err instanceof LandingChanged) return 'changed';
      const reason = ((err as Error).message || 'gh gave no reason.').slice(0, 500);
      const what = open ? `push ${a.title}'s verified work to PR #${open.number}` : `open a pull request for ${a.title}`;
      this.o.ctx.emit('notify', { level: 'warning', message: `Could not ${what}: ${reason}`, agentId: a.id });
      this.o.ctx.telemetry?.service.track('pr_auto_opened', { outcome: 'failed' });
      this.o.ctx.log.debug('landing failed; left to the Open PR button', { agent: a.id });
      return 'failed';
    }
  }

  // ---------------------------------------------------------------- local landing (ADR 0038, 2026-12-02; off the project folder 2026-12-10)

  /**
   * Local landing: what Verified work lands on (ADR 0038 amendment 2026-12-10), never the project folder's state.
   * With push: `<remote>/<base>` as last fetched (`branch.<base>.remote`, else `origin`); no remote, or no such
   * remote-tracking branch, holds (`no_upstream`). Without: the local `refs/heads/<base>`, held when it does not exist
   * (`main_not_base`, naming it) and while a merge, rebase, revert or cherry-pick is in progress in the checkout where
   * `<base>` is checked out (`main_dirty`, naming the operation, its conflicted files and that checkout when it is not
   * the project folder).
   * `head` is the target's commit and `ref` its short name (`origin/main`, `main`), as landed notices name it.
   */
  async landingTarget(projectId: string, base: string, push: boolean): Promise<LocalMainCheck> {
    const p = this.project(projectId);
    const missing: LocalMainCheck = { ok: false, hold: 'main_not_base', detail: { branch: base.slice(0, 250) } };
    if (!isSafeRef(base)) return missing;
    const git = new Git({ cwd: p.path, env: { GIT_OPTIONAL_LOCKS: '0' } });
    if (push) {
      const remote = await landingRemote(git, base);
      const ref = remote ? `${remote}/${base}` : undefined;
      const sha = ref ? await git.revParse(`refs/remotes/${ref}`) : undefined;
      return ref && sha ? { ok: true, head: sha, ref } : { ok: false, hold: 'no_upstream' };
    }
    const sha = await git.revParse(`refs/heads/${base}`);
    if (!sha) return missing;
    const co = await checkoutOf(git, base).catch(() => undefined);
    const operation = co && (await operationInProgress(git.at(co)));
    if (co && operation) {
      const files = [...new Set((await git.at(co).out(['diff', '--name-only', '--diff-filter=U', '-z']).catch(() => '')).split('\0').filter(Boolean).map((f) => f.slice(0, 1000)))];
      const detail: LocalLandingHoldDetail = {
        operation,
        ...(samePath(co, p.path) ? {} : { folder: co }),
        ...(files.length ? { files: files.slice(0, LOCAL_LANDING_HOLD_FILES) } : {}),
        ...(files.length > LOCAL_LANDING_HOLD_FILES ? { more: files.length - LOCAL_LANDING_HOLD_FILES } : {}),
      };
      return { ok: false, hold: 'main_dirty', detail };
    }
    return { ok: true, head: sha, ref: base };
  }

  /** Local landing: git has no name and email for the merge commits it makes in this project (`missingIdentity`). */
  async identityMissing(projectId: string): Promise<boolean> {
    return missingIdentity(new Git({ cwd: this.project(projectId).path }));
  }

  /** Local landing: the landing target's commit (a retry is due once it moves); undefined when it cannot tell. */
  async landingHead(projectId: string, base: string, push: boolean): Promise<string | undefined> {
    if (!this.o.projects.get(projectId)) return undefined;
    const t = await this.landingTarget(projectId, base, push).catch(() => undefined);
    return t?.ok ? t.head : undefined;
  }

  /** Local landing, push on: how many commits of `sha` the checkout of `base` lacks (0: caught up, or checked out nowhere). */
  async checkoutBehind(projectId: string, base: string, sha: string): Promise<number> {
    const p = this.project(projectId);
    if (!isSafeRef(base)) return 0;
    const co = await checkoutOf(new Git({ cwd: p.path, env: { GIT_OPTIONAL_LOCKS: '0' } }), base).catch(() => undefined);
    return co ? behindCount(new Git({ cwd: co }), sha) : 0;
  }

  /**
   * Local landing: a signature of the main checkout's local state of `files` (paths from the repository root, as
   * git names files that would be overwritten): their status and content. It changes when a person commits,
   * discards or edits them, and not when other work lands.
   */
  async mainFilesState(projectId: string, files: string[]): Promise<string> {
    const p = this.project(projectId);
    const env = { GIT_OPTIONAL_LOCKS: '0' };
    const top = (await new Git({ cwd: p.path }).out(['rev-parse', '--show-toplevel'], { env })).trim();
    const git = new Git({ cwd: top });
    const list = [...new Set(files)].sort().slice(0, 50);
    const status = await git.out(['status', '--porcelain', '-z', '--untracked-files=all', '--', ...list.map((f) => `:(top,literal)${f}`)], { env });
    const present = list.filter((f) => existsSync(join(top, f)));
    const blobs = present.length ? await git.out(['hash-object', '--no-filters', '--', ...present], { env }) : '';
    return createHash('sha256').update(list.join('\0')).update('\0\0').update(status).update('\0\0').update(blobs).digest('hex');
  }

  /** Whether commit `sha` (the landing target) is already in the agent's branch. False when it cannot tell. */
  async branchHas(agentId: string, sha: string): Promise<boolean> {
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !existsSync(a.worktreePath) || !/^[0-9a-f]{40,64}$/.test(sha)) return false;
    return new Git({ cwd: a.worktreePath }).test(['merge-base', '--is-ancestor', '--end-of-options', sha, 'HEAD'], { env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => false);
  }

  /**
   * Local landing, "keep the branch current": merge main (`sha`, the landing target of `base`) into the
   * agent's worktree. Never under a working agent; leftovers are committed first for the agent, as Merge
   * does; never a rebase. A conflict aborts the merge and changes nothing in the worktree, and sets "Conflicts
   * with main" (`baseConflict`, target `ref`: the landing target's name, `main` or `origin/main`) so Ask to resolve › keep-current can send it. A clean
   * merge clears it. Serialised with Push to PR.
   */
  mergeMainIntoBranch(agentId: string, base: string, sha: string, ref = base): Promise<{ ok: boolean; conflicts: string[]; merged: boolean; error?: string }> {
    return this.serialPush(agentId, async () => {
      const a = this.agent(agentId);
      const p = this.project(a.projectId);
      if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path) || !existsSync(a.worktreePath)) throw new IpcError('This agent has no worktree of its own.', 'conflict');
      const worktree = a.worktreePath;
      await this.refuseWhileWorking(a, worktree, 'Merge main in');
      await this.commitPending(a, worktree, 'uncommitted work', 'merging main in');
      const r = await mergeRefInto(worktree, sha, { message: `Merge ${base} into ${a.branch.replace(/^refs\/heads\//, '')}`, trailers: [`Oide-Agent: ${a.title}`] });
      if (!r.ok && r.conflicts.length) {
        // Conflicts where both sides only added lines: keep both; the queue then runs the gate on the merged tree.
        if (this.keepBothOn(p.id) && (await this.mergeKeepingBoth(a, worktree, sha, base)).outcome !== 'needs_agent') {
          await this.settleDiff(a.id);
          this.changed(a.projectId);
          return { ok: true, conflicts: [], merged: true };
        }
        this.noteConflicts(p.id, r.conflicts, false);
        // "Conflicts with main", as keep-current sets it: Ask to resolve › keep-current (by a person, or the
        // gate's conflict round under Autopilot) sends exactly these. Binary files and submodules from merge-tree.
        const wt = new Git({ cwd: worktree });
        const head = await wt.revParse('HEAD');
        const f = head ? await this.mergeTree(wt, head, sha) : undefined;
        const files = (f?.conflicts && f.files.length ? f.files : r.conflicts).slice(0, 1000);
        this.o.agents.setBaseConflict?.(a.id, { target: ref, targetSha: sha, files, binary: f?.binary ?? [], submodules: f?.submodules ?? [], at: Date.now() });
      } else if (r.ok) this.o.agents.setBaseConflict?.(a.id, undefined);
      if (r.merged) await this.settleDiff(a.id);
      this.changed(a.projectId);
      return r;
    });
  }

  /**
   * Local landing: land the agent's Verified branch on the landing target (`target`, the commit `landingTarget`
   * named) with no checkout (ADR 0038 amendment 2026-12-10). Under the agent's push queue: leftovers are committed
   * for it, the branch commit pinned, `beforeMerge` asked (false, or anything moved since: `LandingChanged`, nothing
   * landed), the target checked to be in the pinned commit, then `git commit-tree <pinned>^{tree} -p <target> -p
   * <pinned>` with the message the Merge button writes: its tree is the verified tree, read back (fail closed).
   * Then, one at a time per project, the target moves as a fast-forward (`advanceTarget`): pushed with push on,
   * else the branch's checkout fast-forwarded or `update-ref` compare-and-swap. Then archive and keep-current as
   * Merge does.
   */
  landCommit(agentId: string, o: { base: string; push: boolean; target: string; beforeMerge: () => Promise<boolean> }): Promise<LandCommitResult> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) throw new IpcError(PROJECT_FOLDER, 'conflict');
    const branch = a.branch;
    const worktree = a.worktreePath;
    if (!existsSync(worktree)) throw new LandingChanged();
    return this.serialPush(a.id, async (): Promise<LandCommitResult> => {
      await this.refuseWhileWorking(a, worktree, 'Merge');
      await this.commitPending(a, worktree, 'uncommitted work', 'merging');
      const wt = new Git({ cwd: worktree });
      const pinned = await wt.revParse(branch);
      if (!pinned || !(await o.beforeMerge())) throw new LandingChanged();
      // Nothing moved while the check ran: the branch is the commit it approved, and nothing is left uncommitted.
      if ((await wt.revParse(branch)) !== pinned || (await this.hasLocalChanges(worktree))) throw new LandingChanged();
      const git = new Git({ cwd: p.path });
      if (!(await git.test(['merge-base', '--is-ancestor', '--end-of-options', o.target, pinned]))) throw new LandingChanged();
      const built = await buildMergeCommit(git, { target: o.target, pinned, message: [`Merge ${branch} (${a.title})`] });
      const adv = await this.serialPush(`main:${p.id}`, () => this.advanceTarget(p, o.base, o.push, o.target, built.sha, a));
      if (!adv.ok) return adv;
      this.changed(p.id);
      await this.archiveLanded(a, p, worktree, branch, built.sha);
      // The target moved: the other waiting branches can be brought up to date now, not at the next fetch round.
      void this.keepCurrent().catch((err: unknown) => this.o.ctx.log.warn('keeping branches current failed', (err as Error).message));
      return { ok: true, sha: built.sha, pushed: o.push, ...(adv.checkout ? { checkout: adv.checkout } : {}) };
    });
  }

  /** The agent's branch landed as merge commit `sha`: archived as merged, as Merge does, when nothing of it is left behind. */
  private async archiveLanded(a: AgentSummary, p: Project, worktree: string, branch: string, sha: string): Promise<void> {
    this.mergeConflicts.delete(a.id);
    if (!(await this.fullyMerged(p.path, worktree, branch, sha))) return;
    // As Merge does: merged agents move to the Archived view; worktree cleanup follows Settings.
    const cleanup = this.markForCleanup(a.id, 'merged');
    await this.o.archiveMerged(a.id, { mergeCommit: sha, deleteWorktree: false });
    if (cleanup === 'right-away') this.cleanUpInBackground(a.id);
  }

  /** The files the agent's work changes against its base, uncommitted and untracked ones included; empty when git cannot tell. */
  async changedFilesOf(agentId: string): Promise<string[]> {
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !a.baseRef || !existsSync(a.worktreePath)) return [];
    return changedFiles(new Git({ cwd: a.worktreePath }), a.baseRef).catch(() => []);
  }

  /** Landing batches need `git merge-tree --write-tree` (git 2.38+). */
  canBatch(projectId: string): Promise<boolean> {
    const p = this.o.projects.get(projectId);
    return p ? gitAtLeast(new Git({ cwd: p.path }), 2, 38) : Promise.resolve(false);
  }

  /**
   * One link of a landing batch (ADR 0038 amendment 2026-12-11, Batches), with no checkout and no ref moved: under the
   * agent's push queue, leftovers are committed for it, the branch commit is pinned, `still` asked (false, or a branch
   * that moved: `LandingChanged`), then that commit is merged onto `onto` with `git merge-tree` and committed as the
   * queue's merge commits are (same message, author and parents). `conflicts`: it does not merge cleanly there.
   */
  stackForBatch(agentId: string, o: { onto: string; still: () => Promise<boolean> }): Promise<{ ok: true; pinned: string; sha: string } | { ok: false; conflicts: string[] }> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!a.branch || !a.worktreePath || samePath(a.worktreePath, p.path)) throw new IpcError(PROJECT_FOLDER, 'conflict');
    const branch = a.branch;
    const worktree = a.worktreePath;
    if (!existsSync(worktree)) throw new LandingChanged();
    return this.serialPush(a.id, async () => {
      await this.refuseWhileWorking(a, worktree, 'Merge');
      await this.commitPending(a, worktree, 'uncommitted work', 'merging');
      const pinned = await new Git({ cwd: worktree }).revParse(branch);
      if (!pinned || !(await o.still()) || !(await this.isPinned(worktree, branch, pinned))) throw new LandingChanged();
      const r = await stackMergeCommit(new Git({ cwd: p.path }), { onto: o.onto, pinned, message: [`Merge ${branch} (${a.title})`] });
      return 'conflicts' in r ? { ok: false, conflicts: r.conflicts } : { ok: true, pinned, sha: r.sha };
    });
  }

  /** The branch is still the commit approved, with nothing uncommitted beside it. */
  private async isPinned(worktree: string, branch: string, pinned: string): Promise<boolean> {
    return existsSync(worktree) && (await new Git({ cwd: worktree }).revParse(branch)) === pinned && !(await this.hasLocalChanges(worktree));
  }

  /**
   * Land a batch whose last commit passed the project's checks: with every member's push queue held, each is still its
   * pinned commit and `beforeMerge` says yes (else `LandingChanged`, nothing landed), then the target moves once, from
   * `target` to the last member's merge commit (`advanceTarget`: one push, or one fast-forward), the checkout following
   * once. Each member is archived as merged with its own merge commit.
   */
  landBatch(projectId: string, o: { base: string; push: boolean; target: string; members: readonly BatchMember[]; beforeMerge: () => Promise<boolean> }): Promise<LandBatchResult> {
    const p = this.project(projectId);
    const members = o.members.map((m) => ({ ...m, a: this.agent(m.agentId) }));
    const tip = members[members.length - 1]?.sha;
    if (!tip || members.some(({ a }) => a.projectId !== projectId || !a.branch || !a.worktreePath || samePath(a.worktreePath, p.path))) throw new LandingChanged();
    const pinned = async () => {
      for (const { a, pinned } of members) {
        const now = this.o.agents.get(a.id);
        if (!now || WORKING.has(now.status) || !(await this.isPinned(a.worktreePath!, a.branch!, pinned))) return false;
      }
      return true;
    };
    const land = async (): Promise<LandBatchResult> => {
      if (!(await pinned()) || !(await o.beforeMerge()) || !(await pinned())) throw new LandingChanged();
      const git = new Git({ cwd: p.path });
      if (!(await git.test(['merge-base', '--is-ancestor', '--end-of-options', o.target, tip]))) throw new LandingChanged();
      let from = o.target;
      const steps = members.map(({ a, sha }) => {
        const step = { from, to: sha, landed: a };
        from = sha;
        return step;
      });
      const adv = await this.serialPush(`main:${p.id}`, () => this.advanceTarget(p, o.base, o.push, o.target, tip, steps));
      if (!adv.ok) return adv;
      this.changed(p.id);
      for (const { a, sha } of members) {
        // Landed already: one that cannot be archived now does not keep the others on the Wall.
        await this.archiveLanded(a, p, a.worktreePath!, a.branch!, sha).catch((err: unknown) => this.o.ctx.log.warn('could not archive landed work', { agent: a.id, error: (err as Error).message }));
      }
      void this.keepCurrent().catch((err: unknown) => this.o.ctx.log.warn('keeping branches current failed', (err as Error).message));
      return { ok: true, pushed: o.push, ...(adv.checkout ? { checkout: adv.checkout } : {}) };
    };
    // Always taken in the same order, so two callers never wait on each other.
    const ids = members.map((m) => m.agentId).sort();
    const holding = ids.reduceRight<() => Promise<LandBatchResult>>((next, id) => () => this.serialPush(id, next), land);
    return this.track(holding);
  }

  /**
   * Move the landing target of `base` from `from` to `sha` (a commit with `from` among its first parents), as a
   * fast-forward only. Run under `serialPush('main:<project>')`.
   * - push: `git push <remote> <sha>:refs/heads/<base>` (never forced). Rejected as non-fast-forward: the remote moved,
   *   that branch is fetched (`moved`); any other refusal is `push_refused`. Then the checkout of `<base>` follows,
   *   best effort (`followCheckout`): refused, it stays behind (`checkout.followed` false) and nothing holds.
   * - no push: the checkout of `<base>` (main checkout or any worktree) is fast-forwarded; git refusing over local
   *   changes is `blocked`. Checked out nowhere: `git update-ref refs/heads/<base> <sha> <from>` (compare-and-swap).
   * Running agents hear of the move (landed notices) with the target ref's from and to.
   */
  private async advanceTarget(p: Project, base: string, push: boolean, from: string, sha: string, landed?: AgentSummary | ReadonlyArray<{ from: string; to: string; landed: AgentSummary }>): Promise<TargetAdvance> {
    const git = new Git({ cwd: p.path });
    // A batch moves the ref once; each member's part is told as a move of its own, so a notice names whose work it was.
    const told = (ref: string) => {
      if (Array.isArray(landed)) for (const s of landed as ReadonlyArray<{ from: string; to: string; landed: AgentSummary }>) this.baseMoved({ projectId: p.id, ref, ...s });
      else this.baseMoved({ projectId: p.id, ref, from, to: sha, ...(landed ? { landed: landed as AgentSummary } : {}) });
    };
    const co = await checkoutOf(git, base).catch(() => undefined);
    try {
      if (push) {
        const remote = await landingRemote(git, base);
        if (!remote) return { ok: false, reason: 'push_refused', error: `${base} has no remote to push to.` };
        const ref = `${remote}/${base}`;
        if ((await git.revParse(`refs/remotes/${ref}`)) !== from) return { ok: false, reason: 'moved' };
        let pushed: 'pushed' | 'moved';
        try {
          pushed = await this.track(() => pushCommit(git, remote, sha, base));
        } catch (err) {
          return { ok: false, reason: 'push_refused', error: (err as Error).message || 'git gave no reason.' };
        }
        if (pushed === 'moved') {
          // The remote moved since the last fetch: fetch that one branch; the queue merges it into the branch next.
          let fetchError: string | undefined;
          await this.track(() => fetchBranchOf(git, remote, base)).catch((err: unknown) => {
            fetchError = (err as Error).message || 'git gave no reason';
            this.o.ctx.log.debug('fetching the landing target failed', fetchError);
          });
          const now = await git.revParse(`refs/remotes/${ref}`);
          if (now && now !== from) {
            this.baseMoved({ projectId: p.id, ref, from, to: now });
            return { ok: false, reason: 'moved' };
          }
          // Refused as non-fast-forward, yet the fetch shows no move (it failed, or the push URL is another repository
          // than the fetch URL): not main moving, which would build and push again at once. An error the queue tries
          // again later, a few times at most.
          throw new Error(`the remote refused the push as not a fast-forward, but fetching ${ref} did not show it moved${fetchError ? ` (${fetchError.slice(0, 200)})` : ''}`);
        }
        told(ref);
        if (!co) return { ok: true };
        const c = git.at(co);
        const f = await followCheckout(c, sha).catch((err: unknown): FollowResult => ({ ok: false, why: 'other', error: (err as Error).message }));
        if (f.ok) return { ok: true, checkout: { followed: true } };
        this.o.ctx.log.debug('the checkout of the landing target did not follow', { why: f.why });
        return { ok: true, checkout: { followed: false, behind: await behindCount(c, sha), why: f.why } };
      }
      if (co) {
        const c = git.at(co);
        if ((await c.revParse('HEAD')) !== from) return { ok: false, reason: 'moved' };
        const f = await followCheckout(c, sha);
        if (!f.ok) {
          if (f.blockedBy?.length) return { ok: false, reason: 'blocked', blockedBy: f.blockedBy };
          if ((await c.revParse('HEAD')) !== from) return { ok: false, reason: 'moved' };
          throw new Error(f.error ?? (f.why === 'busy' ? `an operation is in progress where ${base} is checked out` : `git did not fast-forward ${base}`));
        }
      } else {
        const u = await git.run(['update-ref', '-m', 'oIDE local landing', `refs/heads/${base}`, sha, from], { okExitCodes: [0, 1, 128] });
        if (u.exitCode !== 0) return { ok: false, reason: 'moved' };
      }
      told(base);
      return { ok: true };
    } finally {
      this.changed(p.id);
    }
  }

  /**
   * Revert this merge: a revert commit of `sha` (a merge the local queue made), never a reset, on the branch it
   * landed on; pushed when `push`. With `base` and git 2.40+ it is built with no checkout, like landing
   * (`git merge-tree --merge-base=<sha> <tip> <sha>^1`, then `commit-tree` on the landing target, advanced as a
   * fast-forward, the checkout following best effort), so a dirty project folder is no obstacle. Else (an older
   * record or git) in the main checkout, which must then be clean. Conflicts refuse and change nothing.
   */
  revertLocalMerge(projectId: string, sha: string, push: boolean, base?: string): Promise<{ sha: string; pushed: boolean }> {
    const p = this.project(projectId);
    return this.serialPush(`main:${projectId}`, async () => {
      const git = new Git({ cwd: p.path });
      if (base && isSafeRef(base) && (await gitAtLeast(git, 2, 40))) return this.revertOffCheckout(p, sha, push, base);
      const st = await syncState(p.path);
      if (st.dirtyFiles.length) throw new IpcError(`${p.name} has uncommitted changes in the project folder. Commit or stash them, then revert again.`, 'conflict');
      // With push the revert goes out with whatever else the branch holds: never a person's own unpushed commits.
      if (push && st.ahead > 0) {
        throw new IpcError(`${st.branch || 'The branch'} in the project folder has commits that are not pushed yet, and oIDE does not publish them with the revert. Push or move them, then revert again.`, 'conflict');
      }
      if (!(await git.test(['merge-base', '--is-ancestor', '--end-of-options', sha, 'HEAD']).catch(() => false))) {
        throw new IpcError('That merge is no longer on the branch checked out in the project folder.', 'conflict');
      }
      const r = await gitRevertMerge(p.path, sha, { trailers: ['Oide-Agent: oIDE local landing'] });
      this.changed(projectId);
      if (!r.ok) {
        const files = r.conflicts.slice(0, 5).join(', ');
        throw new IpcError(r.conflicts.length ? `Reverting the merge conflicts with later commits (${files}). Nothing was changed.` : (r.error ?? 'git revert failed.'), r.conflicts.length ? 'conflict' : 'git_failed');
      }
      if (!push) return { sha: r.sha, pushed: false };
      try {
        await gitPush(p.path);
        return { sha: r.sha, pushed: true };
      } catch (err) {
        throw new IpcError(`The merge was reverted in the project folder, but the push failed: ${(err as Error).message}`, 'git_failed');
      } finally {
        this.changed(projectId);
      }
    });
  }

  /** `revertLocalMerge` with no checkout (under the project's main queue). The target moving meanwhile is tried again twice. */
  private async revertOffCheckout(p: Project, sha: string, push: boolean, base: string): Promise<{ sha: string; pushed: boolean }> {
    const git = new Git({ cwd: p.path });
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new IpcError('Not a commit id.', 'invalid');
    for (let i = 0; i < 3; i++) {
      const t = await this.landingTarget(p.id, base, push);
      if (!t.ok) throw new IpcError(`oIDE cannot revert it now: ${t.hold === 'no_upstream' ? `${base} has no remote to push to` : localLandingHoldDetailText(t.hold, t.detail)}.`, 'conflict');
      if (!(await git.test(['merge-base', '--is-ancestor', '--end-of-options', sha, t.head]))) throw new IpcError(`That merge is no longer on ${t.ref}.`, 'conflict');
      const r = await revertTree(git, sha, t.head);
      if ('conflicts' in r) throw new IpcError(`Reverting the merge conflicts with later commits (${r.conflicts.slice(0, 5).join(', ')}). Nothing was changed.`, 'conflict');
      const subject = (await git.out(['log', '-1', '--format=%s', '--end-of-options', sha]).catch(() => '')).trim();
      const c = await commitTree(git, r.tree, [t.head], [`Revert "${subject || sha.slice(0, 12)}"`, `This reverts commit ${sha}.`, 'Oide-Agent: oIDE local landing']);
      const adv = await this.advanceTarget(p, base, push, t.head, c.sha);
      if (adv.ok) return { sha: c.sha, pushed: push };
      if (adv.reason === 'push_refused') throw new IpcError(`The merge was not reverted: the push was refused: ${adv.error}`, 'git_failed');
      if (adv.reason === 'blocked') {
        throw new IpcError(`${base} in the project folder has uncommitted changes to ${adv.blockedBy.slice(0, 5).join(', ')} that the revert changes. Commit or stash them, then revert again. Nothing was changed.`, 'conflict');
      }
    }
    throw new IpcError(`${base} kept moving while oIDE reverted the merge. Nothing was changed; revert again in a moment.`, 'conflict');
  }

  // ---------------------------------------------------------------- auto-merge through the forge (ADR 0038)

  private nowMs(): number {
    return (this.o.now ?? Date.now)();
  }

  private autoMergeState(agentId: string, pr: number): AutoMergeState {
    const raw = this.o.store.ui.kv.get<Partial<AutoMergeState>>(AUTOMERGE_KEY(agentId));
    if (!raw || typeof raw !== 'object' || raw.pr !== pr) return { pr, failed: [] };
    const head = typeof raw.requestedHead === 'string' && /^[0-9a-f]{7,64}$/.test(raw.requestedHead) ? raw.requestedHead : undefined;
    const failed = Array.isArray(raw.failed) ? raw.failed.filter((k): k is string => typeof k === 'string').slice(-AUTOMERGE_FAILED_MAX) : [];
    return { pr, failed, ...(head ? { requestedHead: head } : {}), ...(raw.personOff === true ? { personOff: true } : {}) };
  }

  private saveAutoMerge(agentId: string, st: AutoMergeState): void {
    this.o.store.ui.kv.set(AUTOMERGE_KEY(agentId), { ...st, failed: st.failed.slice(-AUTOMERGE_FAILED_MAX) });
  }

  /** The PR was created by oIDE for this agent (Open pull request or landing), not found on the branch. */
  private openedByOide(a: AgentSummary, number: number): boolean {
    if (a.pr?.number === number && a.pr.openedBy === 'oide') return true;
    const raw = this.o.store.ui.kv.get<{ number?: unknown }>(OPENED_KEY(a.id));
    return !!raw && typeof raw === 'object' && raw.number === number;
  }

  private async treeOf(cwd: string, sha: string): Promise<string | undefined> {
    if (!/^[0-9a-f]{7,64}$/.test(sha)) return undefined;
    if (this.o.treeOf) return this.o.treeOf(cwd, sha);
    const r = await new Git({ cwd }).run(['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{tree}`], { okExitCodes: [0, 1, 128], env: { GIT_OPTIONAL_LOCKS: '0' } });
    const tree = r.exitCode === 0 ? r.stdout.trim() : '';
    return /^[0-9a-f]{40,64}$/.test(tree) ? tree : undefined;
  }

  /**
   * Conditions 2 to 4 for this PR head. `ok`: opened by oIDE for this agent, open (not a draft), the
   * agent idle and `verified`, the PR head's tree exactly the tree it was verified on, and no path that
   * needs a person. `stale`: the PR's work is not (or no longer) the verified work: a head commit that
   * is not the verified tree (or not in the worktree at all), the agent working again, the gate running
   * again, a PR fix on its way, a path that needs a person. `no`: nothing to merge or check against (not
   * oIDE's PR, not open, no worktree any more). `unknown`: a check failed this time (git, the paths
   * check) or the agent is paused: neither asked nor turned off this round.
   */
  /** The landing guard: the agent's card is closed (Won't do). An error counts as closed. */
  private async cardClosed(agentId: string): Promise<boolean> {
    const check = this.landing?.cardClosed;
    if (!check) return false;
    return check(agentId).catch(() => true);
  }

  private async mergeReady(a: AgentSummary, pr: AgentPrInfo): Promise<'ok' | 'stale' | 'no' | 'closed' | 'unknown'> {
    const cur = this.o.agents.get(a.id);
    if (!cur || cur.archived || !this.openedByOide(cur, pr.number) || pr.state !== 'open') return 'no';
    if (!pr.headSha || !cur.worktreePath || !existsSync(cur.worktreePath) || samePath(cur.worktreePath, this.o.projects.get(cur.projectId)?.path ?? '')) return 'no';
    if (WORKING.has(cur.status) || cur.prFix || cur.mergeConflict || this.autoFixBusy.has(a.id)) return 'stale';
    const v = cur.verification;
    if (v?.state !== 'verified' || !v.fingerprint) return 'stale';
    let tree: string | undefined;
    try {
      tree = await this.treeOf(cur.worktreePath, pr.headSha);
    } catch {
      return 'unknown';
    }
    if (!tree || tree !== v.fingerprint) return 'stale';
    // Paused on the verified head: nothing is asked while paused, but nothing changed either.
    if (cur.status === 'paused') return 'unknown';
    if (!this.landing) return 'unknown';
    let person: boolean;
    try {
      person = await this.landing.needsPerson(a.id);
    } catch {
      return 'unknown';
    }
    if (person) return 'stale';
    // Verified without its declared checks: not the verified work auto-merge may ask for.
    if (this.landing.uncheckedDeclared && (await this.landing.uncheckedDeclared(a.id).catch(() => true))) return 'stale';
    if (await this.cardClosed(a.id)) return 'closed';
    // Still the same agent state after the awaits.
    const now = this.o.agents.get(a.id);
    if (!now || WORKING.has(now.status) || now.prFix || now.verification?.state !== 'verified' || now.verification.fingerprint !== v.fingerprint) return 'stale';
    return 'ok';
  }

  /** The base branch's rules, cached BRANCH_RULES_TTL_MS per project and base. `fresh`: read from GitHub just now. */
  private async rulesFor(projectId: string, cwd: string, base: string, refresh = false): Promise<{ rules: BaseRules; fresh: boolean }> {
    const key = prKey(projectId, base);
    const hit = this.branchRulesCache.get(key);
    if (hit && !refresh && this.nowMs() - hit.checkedAt < BRANCH_RULES_TTL_MS) return { rules: hit, fresh: false };
    const r = await this.gh.branchRules(cwd, base).catch((err: unknown): BranchRules => ({ state: 'unknown', requiredChecks: 0, requiredReviews: 0, error: (err as Error).message.slice(0, 300) }));
    const rules: BaseRules = { base, state: r.state, requiredChecks: r.requiredChecks, requiredReviews: r.requiredReviews, ...(r.error ? { error: r.error } : {}), checkedAt: this.nowMs() };
    this.branchRulesCache.set(key, rules);
    return { rules, fresh: true };
  }

  private autoMergeFailed(projectId: string): void {
    const b = this.autoMergeBackoff.get(projectId) ?? { failures: 0, until: 0 };
    b.failures++;
    b.until = this.nowMs() + Math.min(AUTOMERGE_MAX_BACKOFF_MS, AUTOMERGE_BACKOFF_MS * 2 ** (b.failures - 1));
    this.autoMergeBackoff.set(projectId, b);
  }

  /** Keep the summary's auto-merge in step with what oIDE just did (the next lookup confirms it). */
  private noteAutoMerge(agentId: string, number: number, autoMerge: NonNullable<AgentPrInfo['autoMerge']>): void {
    const cur = this.o.agents.get(agentId)?.pr;
    if (cur?.number === number) this.o.agents.setPr?.(agentId, { ...cur, autoMerge });
  }

  /**
   * Settings › Projects › Ask the forge to merge verified pull requests, after every PR lookup (the PR
   * watcher's `onPr`). oIDE never merges itself: it asks GitHub to merge once GitHub's own rules are
   * met (`gh pr merge --auto`). In order: the switch is on for the project and the project is trusted
   * (and the machine online); the PR was opened through oIDE for this agent, is open and not a draft; the
   * agent's verification is `verified` and the PR head's tree is the verified tree; the work needs no
   * person; auto-merge is not on yet and was not asked for this head before. Then the guard: the base
   * branch must require a check or a review (else GitHub would merge at once), unless the project's
   * "Merge even without required checks" is on. When the PR's head is no longer the verified work, an
   * auto-merge oIDE asked for is turned off again; it is asked again once the new head is verified.
   * gh refusing is said once and backs off. Never throws.
   */
  autoMergePr(a: AgentSummary, pr: AgentPrInfo): Promise<AutoMergeOutcome> {
    if (this.closed) return Promise.resolve('skipped');
    return this.track(() =>
      this.autoMergePrNow(a, pr).catch((err: unknown) => {
        this.o.ctx.log.warn('auto-merge failed', a.id, (err as Error).message);
        return 'skipped' as const;
      }),
    );
  }

  private async autoMergePrNow(a: AgentSummary, pr: AgentPrInfo): Promise<AutoMergeOutcome> {
    if (pr.state === 'merged' || pr.state === 'closed') {
      this.heldMainRed.delete(a.id);
      // After the merge: counted when oIDE had asked GitHub for it; the record goes either way.
      const raw = this.o.store.ui.kv.get<Partial<AutoMergeState>>(AUTOMERGE_KEY(a.id));
      if (raw && typeof raw === 'object' && raw.pr === pr.number) {
        if (pr.state === 'merged' && typeof raw.requestedHead === 'string') this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'merged' });
        this.o.store.ui.kv.delete(AUTOMERGE_KEY(a.id));
      }
      return 'skipped';
    }
    if (this.closed) return 'skipped';
    const p = this.o.projects.get(a.projectId);
    if (!p?.trusted) return 'skipped';
    if (this.o.isOnline && !this.o.isOnline()) return 'skipped';
    const cfg = this.o.settings.get().agents.landing?.autoMerge?.[a.projectId];
    const cfgOn = forgeAutoMergeOn(this.o.settings.get(), a.projectId);
    const st = this.autoMergeState(a.id, pr.number);
    const ours = !!st.requestedHead && pr.autoMerge?.on === true;
    // Nothing to do (the switch is off and oIDE asked for nothing on this PR): no git, no gh.
    if (!cfgOn && !ours) return 'skipped';
    if (this.autoMergeBusy.has(a.id)) return 'skipped';
    this.autoMergeBusy.add(a.id);
    try {
      const backoff = this.autoMergeBackoff.get(a.projectId);
      const backingOff = !!backoff && this.nowMs() < backoff.until;
      const ready = await this.mergeReady(a, pr);
      if ((ready === 'stale' || ready === 'no' || ready === 'closed' || st.personOff) && ours) {
        // oIDE's request no longer holds (the head is not the verified work, or there is nothing left to
        // check it against): turned off, fail closed. The project's backoff never holds this back; a failed
        // turn-off is tried again on a later lookup, at most every AUTOMERGE_OFF_RETRY_MS.
        const key = `off:${pr.headSha ?? 'unknown'}`;
        if (this.nowMs() < (this.autoMergeOffRetryAt.get(a.id) ?? 0)) return 'skipped';
        const cwd = a.worktreePath && existsSync(a.worktreePath) ? a.worktreePath : p.path;
        try {
          if (!(await this.gh.prAutoMergeOff(cwd, pr.number))) return 'skipped';
          this.autoMergeOffRetryAt.delete(a.id);
        } catch (err) {
          this.autoMergeOffRetryAt.set(a.id, this.nowMs() + AUTOMERGE_OFF_RETRY_MS);
          if (!st.failed.includes(key)) {
            st.failed.push(key);
            this.saveAutoMerge(a.id, st);
            const why = st.personOff ? 'You turned auto-merge off' : ready === 'closed' ? `The card of PR #${pr.number} was closed` : `PR #${pr.number} is no longer exactly the verified work`;
            this.o.ctx.emit('notify', { level: 'warning', message: `${why}, but oIDE could not turn it off on GitHub: ${(err as Error).message}`, agentId: a.id, ...this.viewUrl(pr.url) });
            this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'error' });
          }
          return 'failed';
        }
        delete st.requestedHead;
        this.saveAutoMerge(a.id, st);
        this.noteAutoMerge(a.id, pr.number, { on: false });
        // A person's Turn off that failed before, done now: said already, nothing to count.
        if (st.personOff) return 'turned_off';
        if (ready === 'closed') {
          this.o.ctx.telemetry?.service.track('board_change_reached_agent', { kind: 'landing_refused', autopilot: !!a.autopilot });
          this.o.ctx.emit('notify', { level: 'info', message: `The card of PR #${pr.number} was closed, so oIDE turned its auto-merge off.`, agentId: a.id });
        } else this.o.ctx.emit('notify', { level: 'info', message: `PR #${pr.number} is no longer exactly the verified work, so oIDE turned its auto-merge off. It asks again once the work is verified.`, agentId: a.id });
        this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'turned_off_stale' });
        this.o.ctx.log.debug('auto-merge: turned off for unverified work', { agent: a.id });
        return 'turned_off';
      }
      if (ready !== 'ok' || !cfg?.on || !cfgOn || !pr.headSha || !/^[0-9a-f]{40,64}$/.test(pr.headSha)) return 'skipped';
      // Condition 5. gh too old to say whether auto-merge is on: it cannot be checked, so not asked.
      if (!pr.autoMerge) return 'skipped';
      if (pr.autoMerge.on) {
        // Already on. When oIDE asked for it on an earlier head, the verified new head is still its request.
        if (st.requestedHead && st.requestedHead !== pr.headSha) {
          st.requestedHead = pr.headSha;
          this.saveAutoMerge(a.id, st);
        }
        if (st.requestedHead && !this.o.agents.get(a.id)?.pr?.autoMerge?.byOide) this.noteAutoMerge(a.id, pr.number, { ...pr.autoMerge, byOide: true });
        return 'skipped';
      }
      if (st.personOff || st.requestedHead === pr.headSha || st.failed.includes(`on:${pr.headSha}`) || backingOff) return 'skipped';
      // The guard: GitHub merges at once into a base branch that requires nothing.
      const base = pr.baseBranch;
      if (!base) return 'skipped';
      // Main stays green: while the base branch's CI is red, nothing new is merged into it on its own.
      if (this.mainCiHold?.(a.projectId, base, a.id)) {
        if (this.heldMainRed.get(a.id) !== pr.headSha) {
          this.heldMainRed.set(a.id, pr.headSha);
          this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'held_main_red' });
          this.o.ctx.emit('notify', { level: 'info', message: `${base} is failing CI, so oIDE waits to ask GitHub to merge PR #${pr.number} until it is green again.`, agentId: a.id, ...this.viewUrl(pr.url) });
          this.o.ctx.log.debug('auto-merge: held while the base branch is red', { agent: a.id });
        }
        return 'held_main_red';
      }
      // Not held (main green again): a later red spell says it again.
      this.heldMainRed.delete(a.id);
      const { rules, fresh } = await this.rulesFor(a.projectId, p.path, base);
      if (rules.state !== 'protected' && !cfg.withoutRequiredChecks) {
        if (fresh) {
          this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'refused_unprotected' });
          this.o.ctx.log.debug('auto-merge: base branch requires no check or review (or its rules could not be read); not asked', { agent: a.id, state: rules.state });
        }
        return 'refused_unprotected';
      }
      // Everything again right before asking (the rules lookup took a while).
      const cfgNow = this.o.settings.get().agents.landing?.autoMerge?.[a.projectId];
      if (this.closed || !cfgNow?.on || !forgeAutoMergeOn(this.o.settings.get(), a.projectId) || (rules.state !== 'protected' && !cfgNow.withoutRequiredChecks) || !this.o.projects.get(a.projectId)?.trusted) return 'skipped';
      if (this.mainCiHold?.(a.projectId, base, a.id)) return 'held_main_red';
      if ((await this.mergeReady(a, pr)) !== 'ok') return 'skipped';
      const cur = this.o.agents.get(a.id);
      if (!cur?.worktreePath || (cur.pr && (cur.pr.number !== pr.number || cur.pr.headSha !== pr.headSha))) return 'skipped';
      // Recorded before asking: the same head is never asked for twice, a failure is said once.
      st.requestedHead = pr.headSha;
      this.saveAutoMerge(a.id, st);
      const method = cfgNow.method;
      try {
        // Pinned to the head checked above: GitHub refuses when the branch moved in between.
        if (!(await this.gh.prMerge(cur.worktreePath, pr.number, { method, headSha: pr.headSha }))) {
          const now = this.autoMergeState(a.id, pr.number);
          delete now.requestedHead;
          this.saveAutoMerge(a.id, now);
          return 'skipped';
        }
      } catch (err) {
        const now = this.autoMergeState(a.id, pr.number);
        delete now.requestedHead;
        now.failed.push(`on:${pr.headSha}`);
        this.saveAutoMerge(a.id, now);
        this.autoMergeFailed(a.projectId);
        this.o.ctx.emit('notify', { level: 'warning', message: `Could not ask GitHub to merge PR #${pr.number}: ${(err as Error).message}`, agentId: a.id, ...this.viewUrl(pr.url) });
        this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'error' });
        return 'failed';
      }
      this.autoMergeBackoff.delete(a.projectId);
      // A person pressed Turn off, or took the project's trust away, while the request was in flight:
      // their choice wins. By URL from a neutral folder (the checkout may be untrusted now).
      const after = this.autoMergeState(a.id, pr.number);
      if (after.personOff || !this.o.projects.get(a.projectId)?.trusted) {
        try {
          if (!(await this.gh.prAutoMergeOff(tmpdir(), pr.url))) throw new Error('gh is not available');
        } catch (err) {
          // Still on at GitHub: kept as oIDE's request, so the next lookup turns it off (and a stale head too).
          after.requestedHead = pr.headSha;
          this.saveAutoMerge(a.id, after);
          this.noteAutoMerge(a.id, pr.number, { on: true, method, byOide: true });
          this.o.ctx.emit('notify', { level: 'warning', message: `Auto-merge for PR #${pr.number} could not be turned off: ${(err as Error).message}`, agentId: a.id, ...this.viewUrl(pr.url) });
          return 'failed';
        }
        delete after.requestedHead;
        this.saveAutoMerge(a.id, after);
        this.noteAutoMerge(a.id, pr.number, { on: false });
        return 'skipped';
      }
      this.noteAutoMerge(a.id, pr.number, { on: true, method, byOide: true });
      this.o.ctx.emit('notify', { level: 'info', message: `Asked GitHub to merge PR #${pr.number} (${cur.title}) when its checks pass`, agentId: a.id, ...this.viewUrl(pr.url) });
      this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'requested' });
      this.o.ctx.log.debug('auto-merge: asked GitHub to merge a verified PR', { agent: a.id });
      return 'requested';
    } finally {
      this.autoMergeBusy.delete(a.id);
    }
  }

  /** Review › Turn off: a person turns GitHub's auto-merge off; oIDE does not ask again for this PR. */
  async autoMergeOff(agentId: string): Promise<void> {
    const a = this.agent(agentId);
    const p = this.project(a.projectId);
    if (!p.trusted) throw new IpcError('oIDE does not run gh for untrusted projects.', 'forbidden');
    const pr = a.pr;
    if (!pr || (pr.state !== 'open' && pr.state !== 'draft')) throw new IpcError('This agent has no open pull request.', 'conflict');
    // `personOff` first: a request in flight sees it and turns auto-merge off again itself. oIDE's request
    // (`requestedHead`) is kept until gh confirms, so a failed Turn off is retried on the next lookup and
    // a stale head is still turned off.
    const st = this.autoMergeState(agentId, pr.number);
    st.personOff = true;
    this.saveAutoMerge(agentId, st);
    const cwd = a.worktreePath && existsSync(a.worktreePath) ? a.worktreePath : p.path;
    let ok: boolean;
    try {
      ok = await this.gh.prAutoMergeOff(cwd, pr.number);
    } catch (err) {
      throw new IpcError((err as Error).message, 'git_failed');
    }
    if (!ok) throw new IpcError('The GitHub CLI (gh) is not installed or not signed in.', 'unavailable');
    const done = this.autoMergeState(agentId, pr.number);
    delete done.requestedHead;
    this.saveAutoMerge(agentId, done);
    this.noteAutoMerge(agentId, pr.number, { on: false });
  }

  /**
   * The project lost its trust: oIDE stops watching its PRs, so every auto-merge it asked for there is
   * turned off now. gh gets the PR's URL and runs from a neutral folder, so nothing in the (now
   * untrusted) checkout is read or run. Failures are toasted.
   */
  async autoMergeOffForProject(projectId: string): Promise<number> {
    let n = 0;
    const offline = !!this.o.isOnline && !this.o.isOnline();
    for (const a of this.o.agents.list()) {
      const pr = a.pr;
      if (a.projectId !== projectId || !pr || (pr.state !== 'open' && pr.state !== 'draft')) continue;
      const st = this.autoMergeState(a.id, pr.number);
      if ((!st.requestedHead && !pr.autoMerge?.byOide) || !pr.autoMerge?.on) continue;
      if (offline) {
        // Nothing reaches GitHub offline, and oIDE stops watching this PR: the person is told to turn it off.
        this.o.ctx.emit('notify', { level: 'warning', message: `Offline: auto-merge oIDE asked for on PR #${pr.number} (${a.title}) is still on at GitHub. Turn it off on GitHub.`, agentId: a.id, ...this.viewUrl(pr.url) });
        continue;
      }
      try {
        if (!(await this.gh.prAutoMergeOff(tmpdir(), pr.url))) continue;
      } catch (err) {
        this.o.ctx.emit('notify', { level: 'warning', message: `Could not turn auto-merge off for PR #${pr.number}: ${(err as Error).message}`, agentId: a.id, ...this.viewUrl(pr.url) });
        continue;
      }
      delete st.requestedHead;
      this.saveAutoMerge(a.id, st);
      this.noteAutoMerge(a.id, pr.number, { on: false });
      this.o.ctx.telemetry?.service.track('pr_auto_merge', { outcome: 'turned_off_stale' });
      n++;
    }
    return n;
  }

  /**
   * Settings › Projects: what oIDE found about the rules of the project's base branches: the remote's
   * default branch, the bases of its agents' open PRs and any looked up before (each cached an hour).
   */
  async autoMergeGuard(projectId: string, refresh = false): Promise<{ bases: BaseRules[]; reason?: string }> {
    const p = this.project(projectId);
    if (!p.trusted) return { bases: [], reason: 'oIDE does not run gh for untrusted projects.' };
    if (this.o.isOnline && !this.o.isOnline()) return { bases: [...this.cachedRules(projectId)], reason: 'Offline: the branch rules are read again once you are back online.' };
    const avail = await this.prAvailable(projectId).catch(() => ({ available: false, reason: 'gh could not be asked.' }));
    if (!avail.available) return { bases: [], ...(avail.reason ? { reason: avail.reason } : {}) };
    const bases = new Set<string>();
    const def = await this.defaultBase(p.path);
    if (def) bases.add(def);
    for (const a of this.o.agents.list()) if (a.projectId === projectId && a.pr?.baseBranch && (a.pr.state === 'open' || a.pr.state === 'draft')) bases.add(a.pr.baseBranch);
    for (const r of this.cachedRules(projectId)) bases.add(r.base);
    const out: BaseRules[] = [];
    for (const base of [...bases].slice(0, 10)) out.push((await this.rulesFor(projectId, p.path, base, refresh)).rules);
    return { bases: out };
  }

  private *cachedRules(projectId: string): Iterable<BaseRules> {
    for (const [k, v] of this.branchRulesCache) if (k.startsWith(`${projectId}\0`)) yield v;
  }

  /** The project's default branch: the remote's (`origin/HEAD`), else the main checkout's branch. */
  async defaultBranch(projectId: string): Promise<string | undefined> {
    const p = this.o.projects.get(projectId);
    return p ? this.defaultBase(p.path) : undefined;
  }

  /** The remote's default branch (`origin/HEAD`), else the main checkout's branch. */
  private async defaultBase(cwd: string): Promise<string | undefined> {
    const git = new Git({ cwd });
    const head = await git.run(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { okExitCodes: [0, 1, 128] }).catch(() => undefined);
    const fromOrigin = head?.exitCode === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (fromOrigin && isSafeRef(fromOrigin)) return fromOrigin;
    const cur = await git.run(['rev-parse', '--abbrev-ref', 'HEAD'], { okExitCodes: [0, 128] }).catch(() => undefined);
    const branch = cur?.exitCode === 0 ? cur.stdout.trim() : '';
    return branch && branch !== 'HEAD' && isSafeRef(branch) ? branch : undefined;
  }

  private readyWorktrees(projectId: string): string[] {
    return this.o.readyWorktrees?.(projectId) ?? [];
  }

  async pruneOrphans(projectId: string): Promise<{ removed: string[] }> {
    const p = this.project(projectId);
    const known = [
      ...this.o.agents
        .list()
        .filter((a) => a.projectId === projectId && a.worktreePath)
        .map((a) => a.worktreePath!),
      ...this.o.store.agents.archivedWorktrees(projectId),
      ...this.readyWorktrees(projectId),
    ];
    const orphans = await this.o.worktrees.orphans(p.path, p.id, known);
    const removed: string[] = [];
    for (const o of orphans) {
      try {
        await this.o.worktrees.remove(p.path, o.path, { force: true, deleteBranch: true });
        removed.push(o.path);
      } catch (err) {
        this.o.ctx.log.warn('could not remove orphaned worktree', o.path, err);
      }
    }
    await this.o.worktrees.prune(p.path).catch(() => undefined);
    if (removed.length) this.changed(projectId);
    return { removed };
  }

  // ---------------------------------------------------------------- diff refresh and watchers

  /** Recompute an agent's diff counts after a debounce, then emit `git.changed`. */
  scheduleDiff(agentId: string, delayMs = this.o.debounceMs ?? 400): void {
    if (this.closed) return;
    const key = `agent:${agentId}`;
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void this.refreshDiff(agentId);
      }, delayMs),
    );
  }

  /** Cancel a debounced refresh and recount now; any refresh still in flight is dropped (`latestDiff`). */
  async settleDiff(agentId: string): Promise<void> {
    const key = `agent:${agentId}`;
    const t = this.timers.get(key);
    if (t) clearTimeout(t);
    this.timers.delete(key);
    await this.refreshDiff(agentId);
  }

  /** Latest diff refresh started per agent (from `diffSeq`), so an older one finishing late is dropped. */
  private readonly latestDiff = new Map<string, number>();
  /** `gitState` at each agent's last refresh. */
  private readonly lastGitState = new Map<string, string>();
  private diffSeq = 0;

  async refreshDiff(agentId: string): Promise<void> {
    if (this.closed) return;
    const a = this.o.agents.get(agentId);
    if (!a?.worktreePath || !a.baseRef || !existsSync(a.worktreePath)) return;
    const worktreePath = a.worktreePath;
    const baseRef = a.baseRef;
    // Refreshes can overlap (one per debounce window, and `git diff` can take seconds on a busy
    // machine). Only the latest one started may write: an older, slower one would otherwise put back
    // counts taken before the agent's last change (seen on Windows CI as 1 file instead of 2).
    const seq = ++this.diffSeq;
    this.latestDiff.set(agentId, seq);
    await this.track(async () => {
      try {
        // In a watched checkout the git state is read alongside the counts (one cheap spawn), so a
        // refresh that leaves the counts alone, say after a Read or Grep, only notifies when a commit
        // or push moved things. A checkout no watcher covers notifies on every refresh: no need to read it.
        const watched = this.isWatching(worktreePath);
        const [stat, state] = await Promise.all([
          (this.o.diffStat ?? diffStat)(worktreePath, baseRef),
          watched ? (this.o.gitState ?? gitState)(worktreePath, a.branch).catch(() => undefined) : Promise.resolve(undefined),
        ]);
        if (this.closed || this.latestDiff.get(agentId) !== seq) return;
        const prev = this.o.agents.get(agentId)?.diff;
        this.o.agents.setDiff(agentId, stat);
        const sameStat = !!prev && prev.files === stat.files && prev.additions === stat.additions && prev.deletions === stat.deletions;
        const sameState = state !== undefined && this.lastGitState.get(agentId) === state;
        if (state === undefined) this.lastGitState.delete(agentId);
        else this.lastGitState.set(agentId, state);
        // Working-tree edits that keep the counts are covered by the checkout watcher's throttled
        // `git.changed`; a worktree no watcher covers (an untrusted project) still notifies each time.
        if (!sameStat || !sameState || !watched) this.changed(a.projectId);
      } catch (err) {
        this.o.ctx.log.debug('diff refresh failed', agentId, err);
      } finally {
        if (this.latestDiff.get(agentId) === seq) this.latestDiff.delete(agentId);
      }
    });
  }

  /** Run background git work so dispose() can wait for it (a running `git diff` keeps the worktree locked on Windows). */
  private track<T>(fn: () => Promise<T>): Promise<T> {
    const p = fn();
    this.inflight.add(p);
    const done = () => this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  /** Background git commands still running (diagnostics, tests). */
  get pendingWork(): number {
    return this.inflight.size;
  }

  private readonly checkoutListeners = new Set<CheckoutChangeFn>();

  /**
   * Called (undebounced) on every watcher change of a checkout, e.g. so the quick-open index refreshes.
   * `paths` are absolute, or null when the watcher could not say which changed.
   */
  onCheckoutChange(fn: CheckoutChangeFn): () => void {
    this.checkoutListeners.add(fn);
    return () => this.checkoutListeners.delete(fn);
  }

  /** True when a watcher covers `path` (a watched checkout or a folder inside one); false while one waits to restart after an error. */
  isWatching(path: string): boolean {
    for (const [p, w] of this.watchers) if (w.live && (samePath(p, path) || isInside(p, path))) return true;
    return false;
  }

  /** Watch a checkout; changes refresh the diff of the agents working there and emit `git.changed`. */
  watch(path: string, projectId: string): void {
    if (!this.o.watch || this.closed || this.watchers.has(path) || !existsSync(path)) return;
    const entry: CheckoutWatch = { projectId, sub: Promise.resolve(undefined), live: true, since: this.nowMs(), run: 0, errors: 0 };
    this.watchers.set(path, entry);
    entry.sub = this.startWatch(path, entry);
  }

  private checkoutChanged(path: string, projectId: string, paths: string[] | null): void {
    for (const fn of this.checkoutListeners) fn(path, projectId, paths);
    for (const a of this.o.agents.list()) if (a.worktreePath && samePath(a.worktreePath, path)) this.scheduleDiff(a.id);
    const key = `project:${projectId}`;
    if (this.timers.has(key)) return;
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.changed(projectId);
      }, 1000),
    );
  }

  /** Subscribe for `entry`. After an error (`watchLost`) it also reports one change, for what was missed meanwhile. */
  private startWatch(path: string, entry: CheckoutWatch): Promise<Subscription | undefined> {
    const run = ++entry.run;
    const current = () => this.watchers.get(path) === entry && entry.run === run;
    return this.o.watch!(
      path,
      (paths) => {
        if (current()) this.checkoutChanged(path, entry.projectId, paths);
      },
      (err) => {
        if (current()) this.watchLost(path, entry, err);
      },
    ).then(
      (sub) => {
        if (current() && !entry.live) {
          entry.live = true;
          entry.since = this.nowMs();
          this.checkoutChanged(path, entry.projectId, null);
        }
        return sub;
      },
      (err: unknown) => {
        if (!current()) return undefined;
        if (entry.errors) this.watchLost(path, entry, err);
        else if (err instanceof WatcherLostError) {
          // Not this folder's fault. It never ran, so only the restart reports a change.
          entry.live = false;
          this.watchLost(path, entry, err);
        } else {
          this.o.ctx.log.warn('file watcher failed', path, err);
          // A watcher that never fires must not count as one (isWatching): drop it.
          this.watchers.delete(path);
        }
        return undefined;
      },
    );
  }

  /** The watcher of a checkout reported an error (or did not come back after one): close it and watch again after a wait. */
  private watchLost(path: string, entry: CheckoutWatch, err: unknown): void {
    const wasLive = entry.live;
    if (wasLive && this.nowMs() - entry.since >= WATCH_STABLE_MS) entry.errors = 0;
    const waitMs = Math.min(WATCH_RETRY_MS * 2 ** entry.errors, WATCH_RETRY_MAX_MS);
    entry.errors++;
    entry.run++;
    entry.live = false;
    this.o.ctx.log.warn('file watcher stopped, watching again after a wait', path, { waitMs }, err);
    const closed = entry.sub.then((s) => s?.unsubscribe()).then(
      () => undefined,
      () => undefined,
    );
    entry.sub = closed;
    entry.retry = setTimeout(() => {
      entry.retry = undefined;
      entry.sub = closed.then(() => (this.watchers.get(path) === entry ? this.startWatch(path, entry) : undefined));
    }, waitMs);
    // Events were lost: something changed, but not known what.
    if (wasLive) this.checkoutChanged(path, entry.projectId, null);
  }

  /** Resolves once the folder is let go, also when an earlier call is still closing its watcher (Windows cannot delete it before). */
  async unwatch(path: string): Promise<void> {
    const w = this.watchers.get(path);
    if (w) {
      this.watchers.delete(path);
      if (w.retry) clearTimeout(w.retry);
      const closing: Promise<void> = Promise.all([this.closing.get(path), w.sub.then((sub) => sub?.unsubscribe()).catch(() => undefined)]).then(() => {
        if (this.closing.get(path) === closing) this.closing.delete(path);
      });
      this.closing.set(path, closing);
    }
    await this.closing.get(path);
  }

  async unwatchProject(projectId: string): Promise<void> {
    for (const [path, w] of [...this.watchers]) if (w.projectId === projectId) await this.unwatch(path);
  }

  private armFetchTimer(): void {
    const minutes = this.o.settings.get().agents.fetchIntervalMinutes;
    if (minutes === this.fetchMinutes) return;
    this.fetchMinutes = minutes;
    if (this.fetchTimer) clearInterval(this.fetchTimer);
    this.fetchTimer = undefined;
    if (minutes <= 0) return;
    this.fetchTimer = setInterval(() => void this.fetchAll(), minutes * 60_000);
    this.fetchTimer.unref?.();
  }

  /** While a PR's CI checks run (or are expected after a push), look at that PR every CHECKS_POLL_MS. */
  private armChecksTimer(): void {
    this.checksTimer = setInterval(() => {
      if (this.closed || !this.prs.hasRunningChecks()) return;
      void this.track(() => this.prs.poll('checks'));
    }, CHECKS_POLL_MS);
    this.checksTimer.unref?.();
  }

  /** Background fetch of every project (the only remote command that runs without a click). */
  async fetchAll(): Promise<void> {
    if (this.closed) return;
    await this.fetchRoundNow();
    // Then main's CI (main stays green), before the PR poll: its auto-merge decides on this round's state.
    if (!this.closed && this.mainCiPoll) await this.track(() => this.mainCiPoll!()).catch((err: unknown) => this.o.ctx.log.warn('main CI watch failed', (err as Error).message));
    // Then the PR states (open/draft PRs only; backs off on gh errors).
    if (!this.closed) await this.track(() => this.prs.poll('timer'));
    // Then keep waiting branches current with what they land on (Settings › Agents, off by default), and
    // bring back gate failed work whose failure was not its branch's (verification.md).
    if (!this.closed) await this.keepCurrent().catch((err: unknown) => this.o.ctx.log.warn('keeping branches current failed', (err as Error).message));
    // Then the boards' GitHub issues (kanban-boards.md › Sources; the same rules as the PR states).
    if (!this.closed && this.afterFetch) await this.track(() => this.afterFetch!()).catch((err: unknown) => this.o.ctx.log.warn('issue sync failed', (err as Error).message));
  }

  /** The window got focus: look at open PRs again (throttled in PrWatcher). */
  onWindowFocus(): void {
    if (this.closed || !this.o.background) return;
    void this.track(() => this.prs.poll('focus'));
    // Coming back to oIDE: bring the Projects sidebar's Pull state up to date (throttled).
    if (Date.now() - this.lastRoundAt >= FOCUS_FETCH_MS) void this.fetchRoundNow();
  }

  /**
   * One background fetch of every trusted project with a remote. Skipped when Settings › Agents ›
   * fetch interval is 0 (auto-fetch off) or the machine is offline; a round already running is reused.
   */
  private fetchRoundNow(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.fetchRound) return this.fetchRound;
    if (this.o.settings.get().agents.fetchIntervalMinutes <= 0) return Promise.resolve();
    if (this.o.isOnline && !this.o.isOnline()) return Promise.resolve();
    this.lastRoundAt = Date.now();
    this.fetchRound = this.track(() => this.fetchAllNow()).finally(() => (this.fetchRound = undefined));
    return this.fetchRound;
  }

  private async fetchAllNow(): Promise<void> {
    for (const p of this.o.projects.list()) {
      if (this.closed) return;
      // SEC-03: nothing runs on its own in a project the user has not trusted.
      if (!p.trusted) continue;
      // Refreshes the remote cache on every background round (a remote added since is picked up).
      if (!(await this.hasRemote(p.id, true))) continue;
      await this.fetch(p.id).catch((err) => this.o.ctx.log.debug('background fetch failed', p.path, (err as Error).message));
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    if (this.fetchTimer) clearInterval(this.fetchTimer);
    if (this.startupFetchTimer) clearTimeout(this.startupFetchTimer);
    if (this.checksTimer) clearInterval(this.checksTimer);
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    // Close watchers and let in-flight git commands finish (capped) before the caller removes
    // worktrees or exits: on Windows a running `git diff` keeps files in the worktree open.
    await Promise.all([...this.watchers.keys(), ...this.closing.keys()].map((p) => this.unwatch(p)));
    if (this.inflight.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cap = new Promise<void>((r) => (timer = setTimeout(r, this.o.disposeWaitMs ?? 5000)));
      await Promise.race([Promise.allSettled([...this.inflight]), cap]);
      if (timer) clearTimeout(timer);
      if (this.inflight.size) this.o.ctx.log.warn('git work still running at shutdown', { pending: this.inflight.size });
    }
  }
}

/** `watchingBase`: the main checkout's current branch. */
const HEAD_REF = 'HEAD';
/** `watchingBase`: every remote-tracking branch of origin. */
const REMOTE_REFS = 'refs/remotes/origin';

/** `refs/heads/<branch>` the checkout is on, undefined when detached. */
async function headBranchRef(cwd: string): Promise<string | undefined> {
  const r = await new Git({ cwd })
    .run(['symbolic-ref', '-q', 'HEAD'], { okExitCodes: [0, 1, 128], env: { GIT_OPTIONAL_LOCKS: '0' } })
    .catch(() => undefined);
  const ref = r?.exitCode === 0 ? r.stdout.trim() : '';
  return ref.startsWith('refs/heads/') ? ref : undefined;
}

/** Full ref name → commit, for the refs under `patterns` (`git for-each-ref`). */
async function refShas(cwd: string, patterns: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!patterns.length) return out;
  const text = await new Git({ cwd }).out(['for-each-ref', '--format=%(objectname) %(refname)', ...patterns], { env: { GIT_OPTIONAL_LOCKS: '0' } }).catch(() => '');
  for (const line of text.split('\n')) {
    const at = line.indexOf(' ');
    if (at > 0) out.set(line.slice(at + 1).trim(), line.slice(0, at));
  }
  return out;
}

/** `refs/heads/main` → `main`, `refs/remotes/origin/main` → `origin/main`. */
function shortRef(ref: string): string {
  return ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
}
