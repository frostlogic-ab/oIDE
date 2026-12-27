import { z } from 'zod';
import { Id } from './agent.js';

/**
 * Local landing (ADR 0038 amendment 2026-12-02): with Settings › Projects › How work lands on "Merge into
 * main", a queue per project lands Verified work, oldest first, one at a time, after checking it again with
 * the target merged in. Since the amendment of 2026-12-10 the merge commit is built with git, not in the
 * project folder: the target is `<remote>/<base>` with "and push" (pushed as a fast-forward), else the local
 * `<base>`; a checkout of `<base>` only follows with `git merge --ff-only`, best effort.
 *
 * Why a project's queue holds:
 * - `paused`: Pause in the status bar;
 * - `main_dirty`: push off only, while a merge, rebase, revert or cherry-pick is in progress in the checkout
 *   where the base branch is checked out;
 * - `main_not_base`: push off only, the base branch does not exist locally;
 * - `no_upstream`: push is on and the base branch has no remote (`branch.<base>.remote`, else origin) to land on;
 * - `main_behind`, `main_ahead`: no longer used (2026-12-10: the project folder is off the landing path); kept so
 *   older statuses still parse;
 * - `no_checks`: the project declares no checks, or they are not accepted on this computer: "checks pass"
 *   would mean nothing, so nothing is merged;
 * - `push_refused`: the remote refused a push other than as non-fast-forward (a protected branch, no rights);
 *   nothing landed; held until the remote's branch moves, the setting changes, or a person tries again
 *   (`landing.retry`, one project) or resumes landing;
 * - `no_identity`: git has no name and email for the merge commits. No try is counted, and the queue goes on by itself
 *   once they are set (`localLandingHoldFix` has the commands).
 */
/**
 * Repo artifacts' folder in the project folder (`<project>/.oide/artifacts/`, forward slashes, relative to the
 * project folder). Local changes there do not hold the queue: every card Autopilot moves rewrites its board
 * there, so a project whose board lives in the repo would otherwise never land on its own.
 */
export const REPO_ARTIFACTS_FOLDER = '.oide/artifacts/';

export const LOCAL_LANDING_HOLDS = ['paused', 'main_dirty', 'main_not_base', 'no_upstream', 'main_behind', 'main_ahead', 'no_checks', 'push_refused', 'no_identity'] as const;
export const LocalLandingHold = z.enum(LOCAL_LANDING_HOLDS);
export type LocalLandingHold = z.infer<typeof LocalLandingHold>;

/**
 * What the queue does now: with its current agent, merge main in, wait for the gate's checks, merge into main, push.
 * `batch-checking`: the project's checks run once on a tree with several Verified agents (`batch`).
 */
export const LocalLandingStep = z.enum(['updating', 'checking', 'batch-checking', 'merging', 'pushing']);
export type LocalLandingStep = z.infer<typeof LocalLandingStep>;

/** Safety-net evaluation interval (ms); everything else is event-driven. */
export const LOCAL_LANDING_TICK_MS = 60_000;

/** The files of a `main_dirty` hold named in the status (the first ones; `more` counts the rest). */
export const LOCAL_LANDING_HOLD_FILES = 5;

/** Settings › How work lands › Check up to N Verified changes together: at most this many (1: one at a time). */
export const LOCAL_LANDING_BATCH_MAX = 10;

/** The unfinished git operation of a `main_dirty` hold (`am`: `git am` stopped on a patch). */
export const LocalLandingOperation = z.enum(['merge', 'rebase', 'revert', 'cherry-pick', 'am']);
export type LocalLandingOperation = z.infer<typeof LocalLandingOperation>;

export const LocalLandingHoldDetail = z.object({
  /** `main_dirty`: the operation git says is unfinished. */
  operation: LocalLandingOperation.optional(),
  /** `main_dirty`: the worktree it is unfinished in, when the base branch is not checked out in the project folder. */
  folder: z.string().min(1).max(4096).optional(),
  /** `main_dirty`: the first conflicted files (paths relative to the repository). */
  files: z.array(z.string().min(1).max(1000)).max(LOCAL_LANDING_HOLD_FILES).optional(),
  /** `main_dirty`: how many more conflicted files there are. */
  more: z.number().int().nonnegative().optional(),
  /** `main_not_base`: the base branch, which does not exist on this computer. */
  branch: z.string().min(1).max(250).optional(),
});
export type LocalLandingHoldDetail = z.infer<typeof LocalLandingHoldDetail>;

/** Why a checkout of the base branch did not follow a landing (push on): git refused to fast-forward it. */
export const LocalLandingBehindWhy = z.enum(['local_changes', 'local_commits', 'busy', 'other']);
export type LocalLandingBehindWhy = z.infer<typeof LocalLandingBehindWhy>;

/** Push on: the project folder's checkout of the base branch stayed behind the landed work (no hold). */
export const LocalLandingCheckoutBehind = z.object({
  branch: z.string().min(1).max(250),
  commits: z.number().int().nonnegative(),
  why: LocalLandingBehindWhy,
});
export type LocalLandingCheckoutBehind = z.infer<typeof LocalLandingCheckoutBehind>;

/** The last error of work that waits for its next try, or that oIDE stopped trying: at most this long. */
export const LOCAL_LANDING_ERROR_MAX = 200;

/** Verified work whose landing failed for a reason that clears: tried again at `nextAt`, or sooner when main moves. */
export const LocalLandingRetry = z.object({
  agentId: Id,
  /** What went wrong the last time, shortened ("index.lock exists"). */
  error: z.string().min(1).max(LOCAL_LANDING_ERROR_MAX),
  /** Tries that failed, of `maxTries`. */
  tries: z.number().int().positive(),
  maxTries: z.number().int().positive(),
  nextAt: z.number().int().nonnegative(),
});
export type LocalLandingRetry = z.infer<typeof LocalLandingRetry>;

/**
 * Verified work the queue no longer lands on its own, until it changes or a person merges it. `tries`: its last try
 * failed too (`tries` of them); `conflicts`: main conflicts with it, and a person has to ask the agent to resolve them.
 */
export const LocalLandingStopped = z.object({
  agentId: Id,
  why: z.enum(['tries', 'conflicts']),
  error: z.string().min(1).max(LOCAL_LANDING_ERROR_MAX),
  tries: z.number().int().positive().optional(),
});
export type LocalLandingStopped = z.infer<typeof LocalLandingStopped>;

export const LocalLandingProjectStatus = z.object({
  projectId: Id,
  push: z.boolean(),
  /**
   * The agent the queue works on now, and the step. `since`: step `checking`, when the gate was asked to check it again
   * with the target merged in (the whole queue waits on that re-check).
   */
  current: z.object({ agentId: Id, step: LocalLandingStep, since: z.number().int().nonnegative().optional() }).optional(),
  /** The agents being checked (then landed) together, in the order they land; `current` is the first (ADR 0038, Batches). */
  batch: z.array(Id).min(2).max(LOCAL_LANDING_BATCH_MAX).optional(),
  /** Verified agents waiting their turn, oldest first (the current one, or the batch, not included). */
  queued: z.array(Id).max(100),
  /** Verified agents out of the queue until their next try (absent: none). */
  retrying: z.array(LocalLandingRetry).max(100).optional(),
  /** Verified agents the queue stopped landing, and why (absent: none). */
  stopped: z.array(LocalLandingStopped).max(100).optional(),
  holding: LocalLandingHold.optional(),
  /** When the hold began (ms since epoch); a change of reason is the same hold. Not set while paused alone. */
  holdingSince: z.number().int().nonnegative().optional(),
  /** What holds it, named: `main_dirty` the operation and its conflicted files, `main_not_base` the missing branch. */
  holdingDetail: LocalLandingHoldDetail.optional(),
  /** Push on: the project folder's checkout of the base branch is behind what landed (it did not fast-forward). */
  checkoutBehind: LocalLandingCheckoutBehind.optional(),
});
export type LocalLandingProjectStatus = z.infer<typeof LocalLandingProjectStatus>;

export const LocalLandingStatus = z.object({
  paused: z.boolean(),
  /** Trusted, open projects whose landing mode is "Merge into main". */
  projects: z.array(LocalLandingProjectStatus),
});
export type LocalLandingStatus = z.infer<typeof LocalLandingStatus>;

/** A merge the queue made, named by the id main gave it (the toast's Revert this merge). */
export const LocalMergeId = z.string().regex(/^[a-z0-9-]{8,64}$/);

/** Why landing holds, in plain words, when no more is known (`localLandingHoldDetailText` names the cause). */
export function localLandingHoldText(reason: LocalLandingHold): string {
  switch (reason) {
    case 'paused':
      return 'paused';
    case 'main_dirty':
      return 'a merge or rebase is unfinished in the project folder: finish or abort it';
    case 'main_not_base':
      return 'the base branch does not exist on this computer';
    case 'no_upstream':
      return 'main has no upstream to push to';
    case 'main_behind':
      return 'main is behind its remote: pull first';
    case 'main_ahead':
      return 'main has commits that are not pushed';
    case 'no_checks':
      return 'the project has no accepted checks: oIDE merges only after they pass';
    case 'push_refused':
      return 'the remote refused the push: choose Pull request, or try again once it accepts pushes';
    case 'no_identity':
      return 'git has no name and email for its merge commits: set user.name and user.email';
  }
}

/** What a person runs in a terminal to end a hold (absent: nothing to run), shown in full wherever the hold is. */
export interface LocalLandingHoldFix {
  text: string;
  commands: readonly string[];
}
const IDENTITY_FIX: LocalLandingHoldFix = {
  text: 'Run these on the computer oIDE runs on, as the user oIDE runs as. Landing then goes on by itself.',
  commands: ['git config --global user.name "Your Name"', 'git config --global user.email you@example.com'],
};
export function localLandingHoldFix(reason: LocalLandingHold | undefined): LocalLandingHoldFix | undefined {
  return reason === 'no_identity' ? IDENTITY_FIX : undefined;
}

/**
 * Work that waits for its next try: "Try 1 of 3 failed: index.lock exists. Next try 14:35, or when main moves". `at`:
 * `nextAt` as the reader's clock shows it; undefined while landing is paused (nothing is tried).
 */
export function localLandingRetryText(r: LocalLandingRetry, at: string | undefined): string {
  return `Try ${r.tries} of ${r.maxTries} failed: ${r.error}. ${at ? `Next try ${at}, or when main moves` : 'The next try waits until landing resumes'}`;
}

/** Work the queue stopped landing: "oIDE stopped after 3 tries: index.lock exists. Merge it from Review". */
export function localLandingStoppedText(s: LocalLandingStopped): string {
  if (s.why === 'conflicts') return `oIDE did not merge it: ${s.error}. Ask it to resolve the conflicts from Review`;
  return `oIDE stopped after ${s.tries ?? 1} ${s.tries === undefined || s.tries === 1 ? 'try' : 'tries'}: ${s.error}. Merge it from Review`;
}

/** What a person can do about a hold, where it shows (the board strip and Review's landing note). */
export type LocalLandingHoldAction = 'review_checks' | 'try_again' | 'change_landing' | 'show_changes' | 'copy_commands';

/**
 * Each hold's actions, the one that fixes it first. Every hold but `paused` (Resume in the status bar) needs one:
 * `show_changes` only when there is something to see in the project folder.
 */
const HOLD_ACTIONS: Record<LocalLandingHold, readonly LocalLandingHoldAction[]> = {
  paused: [],
  main_dirty: ['show_changes'],
  main_not_base: ['change_landing'],
  no_upstream: ['change_landing'],
  main_behind: ['show_changes'],
  main_ahead: ['show_changes'],
  no_checks: ['review_checks'],
  push_refused: ['try_again', 'change_landing'],
  no_identity: ['copy_commands'],
};

export function localLandingHoldActions(reason: LocalLandingHold): readonly LocalLandingHoldAction[] {
  return HOLD_ACTIONS[reason];
}

const OPERATION_TEXT: Record<LocalLandingOperation, string> = {
  merge: 'a merge',
  rebase: 'a rebase',
  revert: 'a revert',
  'cherry-pick': 'a cherry-pick',
  am: 'a patch (git am)',
};

/**
 * A hold with what causes it named, the same wherever it shows: "a merge is unfinished in the project folder, with
 * conflicts in a.ts, b.ts and 3 more: finish or abort it", "the branch main does not exist on this computer".
 * Without a detail, `localLandingHoldText`.
 */
export function localLandingHoldDetailText(reason: LocalLandingHold, detail?: LocalLandingHoldDetail): string {
  if (reason === 'main_dirty' && detail) {
    const what = detail.operation ? OPERATION_TEXT[detail.operation] : 'a merge or rebase';
    const files = detail.files ?? [];
    const more = detail.more ?? 0;
    const list = more > 0 ? `${files.join(', ')} and ${more} more` : files.length > 1 ? `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}` : files[0];
    return `${what} is unfinished in ${detail.folder ?? 'the project folder'}${files.length ? `, with conflicts in ${list}` : ''}: finish or abort it`;
  }
  if (reason === 'main_not_base' && detail?.branch) return `the branch ${detail.branch} does not exist on this computer`;
  return localLandingHoldText(reason);
}

/**
 * The board strip's and Review's line for a project whose queue holds (never for Pause, which a person
 * chose): "Landing holds: the branch main does not exist on this computer · 27 waiting". Undefined when it does not hold.
 */
export function localLandingHoldLine(p: Pick<LocalLandingProjectStatus, 'holding' | 'holdingDetail' | 'queued'> | undefined): string | undefined {
  if (!p?.holding || p.holding === 'paused') return undefined;
  return `Landing holds: ${localLandingHoldDetailText(p.holding, p.holdingDetail)} · ${p.queued.length} waiting`;
}

/**
 * The Wall tile's and Review's line for an agent checked together with others (ADR 0038, Batches): "Landing: being
 * checked with main and 2 others". Undefined when it is in no batch.
 */
export function localLandingBatchLine(p: Pick<LocalLandingProjectStatus, 'batch' | 'current'> | undefined, agentId: string): string | undefined {
  if (!p?.batch?.includes(agentId)) return undefined;
  const n = p.batch.length - 1;
  const others = `${n} ${n === 1 ? 'other' : 'others'}`;
  return p.current?.step === 'merging' || p.current?.step === 'pushing' ? `Landing: merging together with ${others}` : `Landing: being checked with main and ${others}`;
}

/**
 * The note for a project folder that did not follow a landing (push on, no hold): "main in the project folder is 3
 * commits behind: your local changes touch files that landed. Pull when ready."
 */
export function localLandingBehindText(b: LocalLandingCheckoutBehind): string {
  const n = `${b.commits} ${b.commits === 1 ? 'commit' : 'commits'}`;
  switch (b.why) {
    case 'local_changes':
      return `${b.branch} in the project folder is ${n} behind: your local changes touch files that landed. Pull when ready.`;
    case 'local_commits':
      return `${b.branch} in the project folder is ${n} behind and has commits of its own. Pull when ready.`;
    case 'busy':
      return `${b.branch} in the project folder is ${n} behind: a merge or rebase is in progress there. Pull when ready.`;
    case 'other':
      return `${b.branch} in the project folder is ${n} behind. Pull when ready.`;
  }
}
