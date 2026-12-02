import { z } from 'zod';

/**
 * Main stays green (autopilot.md › Main stays green): main watches the latest CI runs on each trusted
 * project's default branch through the user's own `gh`. A workflow whose latest finished run fails becomes
 * one card on the project's board (author `oide`, never in the queue); green again is an oIDE comment on
 * it. While main is red, oIDE does not ask GitHub to auto-merge (Settings › Projects, on by default).
 * These are the parts main and the renderer share.
 */

/** How the card for a failing workflow is titled: `main is failing: <workflow>` (the branch is the real default branch). */
export function mainCiCardTitle(branch: string, workflow: string): string {
  return `${branch} is failing: ${workflow}`.slice(0, 500);
}
/** The oIDE comment on that card once the workflow passes on the default branch again. */
export function mainCiGreenComment(branch: string): string {
  return `${branch} is green again.`;
}

/** The oIDE comment on that card when another workflow fails on the same branch while it is open (one card per failure). */
export function mainCiAlsoFailingComment(workflow: string, url: string | undefined): string {
  return `${workflow} is failing too${url ? `: ${url}` : '.'}`;
}

/** Why oIDE does not watch a project's main CI. */
export const MAIN_CI_REASONS = ['untrusted', 'fetch-off', 'offline', 'gh-missing', 'no-remote', 'no-branch'] as const;
export const MainCiReason = z.enum(MAIN_CI_REASONS);
export type MainCiReason = z.infer<typeof MainCiReason>;

/** What Readiness says when main's CI is not watched. */
export const MAIN_CI_REASON_TEXT: Record<MainCiReason, string> = {
  untrusted: 'oIDE runs gh only in trusted projects.',
  'fetch-off': "Background fetch is off (Settings › Agents › Fetch interval): oIDE looks at main's CI after each fetch.",
  offline: "Offline: main's CI is read again once you are back online.",
  'gh-missing': 'The GitHub CLI (gh) is not installed or not signed in.',
  'no-remote': 'The project has no git remote: there is no CI to watch.',
  'no-branch': "oIDE could not tell the project's default branch.",
};

/** One workflow's latest finished run on the default branch, as oIDE last saw it. */
export const MainCiWorkflow = z.object({
  name: z.string().max(200),
  state: z.enum(['green', 'red']),
  url: z.string().max(2000).optional(),
  /** The card oIDE made for this red run (board and card id), while it is red. */
  card: z.object({ boardId: z.string().max(128), cardId: z.string().max(64) }).optional(),
});
export type MainCiWorkflow = z.infer<typeof MainCiWorkflow>;

/**
 * `git.mainCi`: the project's main CI as the last look found it. `reason`: why it is not watched now
 * (nothing else is meaningful then). `state`: `red` when a workflow's latest finished run failed, `green`
 * when every workflow's passed, `unknown` before the first look or without runs. `holding`: oIDE is not
 * asking GitHub to auto-merge in this project now (main is red and the project's hold is on).
 */
export const MainCiStatus = z.object({
  projectId: z.string().max(128),
  reason: MainCiReason.optional(),
  branch: z.string().max(255).optional(),
  state: z.enum(['green', 'red', 'unknown']),
  workflows: z.array(MainCiWorkflow).max(50),
  checkedAt: z.number().optional(),
  /** The last look failed (gh's message, cut); oIDE backs off. */
  error: z.string().max(300).optional(),
  holding: z.boolean(),
});
export type MainCiStatus = z.infer<typeof MainCiStatus>;
