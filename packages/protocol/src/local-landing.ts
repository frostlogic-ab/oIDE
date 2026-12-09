import { z } from 'zod';
import { Id } from './agent.js';

/**
 * Local landing (ADR 0038 amendment 2026-12-02): with Settings › Projects › How work lands on "Merge into
 * main", a queue per project merges Verified work into the main checkout, oldest first, one at a time,
 * after checking it again with main merged in; "and push" pushes main after.
 *
 * Why a project's queue holds:
 * - `paused`: Pause in the status bar;
 * - `main_dirty`: the main checkout has local changes (tracked or untracked) or a merge in progress; oIDE's
 *   own repo artifacts (`REPO_ARTIFACTS_FOLDER`: the board Autopilot moves cards on, designs, docs) do not
 *   count, since oIDE writes them in the project folder as it works and a merge never includes them;
 * - `main_not_base`: the main checkout is not on the agents' base branch (or on a detached HEAD);
 * - `no_upstream`: push is on and main's branch has no upstream to push to;
 * - `main_behind`: push is on and main is behind its upstream (pull first);
 * - `main_ahead`: push is on and main has commits that are not pushed (a person's, or a push that failed).
 * - `no_checks`: the project declares no checks, or they are not accepted on this computer: "checks pass"
 *   would mean nothing, so nothing is merged;
 * - `push_refused`: the remote refused the last push (a protected branch, no rights); held until main is
 *   no longer ahead of its upstream (a person pushed) or the setting changes.
 */
/**
 * Repo artifacts' folder in the project folder (`<project>/.oide/artifacts/`, forward slashes, relative to the
 * project folder). Local changes there do not hold the queue: every card Autopilot moves rewrites its board
 * there, so a project whose board lives in the repo would otherwise never land on its own.
 */
export const REPO_ARTIFACTS_FOLDER = '.oide/artifacts/';

export const LOCAL_LANDING_HOLDS = ['paused', 'main_dirty', 'main_not_base', 'no_upstream', 'main_behind', 'main_ahead', 'no_checks', 'push_refused'] as const;
export const LocalLandingHold = z.enum(LOCAL_LANDING_HOLDS);
export type LocalLandingHold = z.infer<typeof LocalLandingHold>;

/** What the queue does with its current agent: merge main in, wait for the gate's checks, merge into main, push. */
export const LocalLandingStep = z.enum(['updating', 'checking', 'merging', 'pushing']);
export type LocalLandingStep = z.infer<typeof LocalLandingStep>;

/** Safety-net evaluation interval (ms); everything else is event-driven. */
export const LOCAL_LANDING_TICK_MS = 60_000;

/** The files of a `main_dirty` hold named in the status (the first ones; `more` counts the rest). */
export const LOCAL_LANDING_HOLD_FILES = 5;

export const LocalLandingHoldDetail = z.object({
  /** `main_dirty`: the first local changes of the main checkout (paths relative to the repository). */
  files: z.array(z.string().min(1).max(1000)).max(LOCAL_LANDING_HOLD_FILES).optional(),
  /** `main_dirty`: how many more changed paths there are. */
  more: z.number().int().nonnegative().optional(),
  /** `main_not_base`: the branch the main checkout is on (absent on a detached HEAD). */
  branch: z.string().min(1).max(250).optional(),
});
export type LocalLandingHoldDetail = z.infer<typeof LocalLandingHoldDetail>;

export const LocalLandingProjectStatus = z.object({
  projectId: Id,
  push: z.boolean(),
  /** The agent the queue works on now, and the step. */
  current: z.object({ agentId: Id, step: LocalLandingStep }).optional(),
  /** Verified agents waiting their turn, oldest first (the current one not included). */
  queued: z.array(Id).max(100),
  holding: LocalLandingHold.optional(),
  /** When the hold began (ms since epoch); a change of reason is the same hold. Not set while paused alone. */
  holdingSince: z.number().int().nonnegative().optional(),
  /** What holds it, named: `main_dirty` the first files (and how many more), `main_not_base` the branch the checkout is on. */
  holdingDetail: LocalLandingHoldDetail.optional(),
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

/** What the status bar says about a hold, in plain words. */
export function localLandingHoldText(reason: LocalLandingHold): string {
  switch (reason) {
    case 'paused':
      return 'paused';
    case 'main_dirty':
      return 'main has local changes';
    case 'main_not_base':
      return 'the project folder is not on the base branch';
    case 'no_upstream':
      return 'main has no upstream to push to';
    case 'main_behind':
      return 'main is behind its remote: pull first';
    case 'main_ahead':
      return 'main has commits that are not pushed';
    case 'no_checks':
      return 'the project has no accepted checks: oIDE merges only after they pass';
    case 'push_refused':
      return 'the remote refused the push: push main yourself, or choose Pull request';
  }
}

/**
 * A hold with what causes it named: "main has local changes in .oide/config.json, README.md and 3 more",
 * "the project folder is on feature/x, not the base branch". Without a detail, `localLandingHoldText`.
 */
export function localLandingHoldDetailText(reason: LocalLandingHold, detail?: LocalLandingHoldDetail): string {
  if (reason === 'main_dirty' && detail?.files?.length) {
    const files = detail.files;
    const more = detail.more ?? 0;
    const list = more > 0 ? `${files.join(', ')} and ${more} more` : files.length > 1 ? `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}` : files[0];
    return `main has local changes in ${list}`;
  }
  if (reason === 'main_not_base' && detail?.branch) return `the project folder is on ${detail.branch}, not the base branch`;
  return localLandingHoldText(reason);
}

/**
 * The board strip's and Review's line for a project whose queue holds (never for Pause, which a person
 * chose): "Landing holds: main has local changes in .oide/config.json · 27 waiting". Undefined when it does not hold.
 */
export function localLandingHoldLine(p: Pick<LocalLandingProjectStatus, 'holding' | 'holdingDetail' | 'queued'> | undefined): string | undefined {
  if (!p?.holding || p.holding === 'paused') return undefined;
  return `Landing holds: ${localLandingHoldDetailText(p.holding, p.holdingDetail)} · ${p.queued.length} waiting`;
}
