import { z } from 'zod';
import type { BoardCard, BoardProperty, KanbanBoard } from './board.js';

/**
 * GitHub issues as a source of board cards (kanban-boards.md › Sources). Main reads the issues with
 * the user's own `gh` (`GhCli.issueList`), and `IssueSyncService` turns them into cards as author `oide`.
 * These are the parts main and the renderer share.
 */

/** The `url` property that links a card to its issue (created on the board when missing). */
export const ISSUE_PROPERTY = 'Issue';
/** How the body of an imported card starts: `Imported from <url> · opened by @login`. */
export const ISSUE_IMPORTED_PREFIX = 'Imported from ';
/** The oIDE comment when an imported issue changed on GitHub (once per change). */
export const ISSUE_CHANGED_COMMENT = 'The issue changed on GitHub. Its new text is not on this card: use Refresh from issue in the card to take it.';
/** The oIDE comment when the issue of a card oIDE did not make (linked by hand, or imported on another computer) changed. */
export const ISSUE_CHANGED_PLAIN_COMMENT = 'The issue changed on GitHub.';
/** The oIDE comment when an imported issue was closed on GitHub (once). The card does not move. */
export const ISSUE_CLOSED_COMMENT = 'Closed on GitHub.';
/** At most one sync of a board every this many ms (the timer and Sync now alike). */
export const ISSUE_SYNC_MIN_MS = 2 * 60_000;

/** A GitHub issue URL: host (lower-cased), owner, repository and number. */
export interface IssueRef {
  host: string;
  owner: string;
  repo: string;
  number: number;
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/;

/** `https://<host>/<owner>/<repo>/issues/<n>` → its parts, or undefined for anything else. */
export function parseIssueUrl(url: string): IssueRef | undefined {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || !HOST.test(u.host)) return undefined;
  const parts = u.pathname.split('/');
  if (parts.length !== 5 || parts[0] !== '' || parts[3] !== 'issues') return undefined;
  const [, owner, repo, , n] = parts as [string, string, string, string, string];
  if (!NAME.test(owner) || !NAME.test(repo) || !/^[1-9]\d{0,9}$/.test(n)) return undefined;
  return { host: u.host.toLowerCase(), owner, repo, number: Number(n) };
}

/** Whether an issue and a repository are the same GitHub repository (owner and name ignore case, as GitHub does). */
export function sameRepo(a: { host: string; owner: string; repo: string }, b: { host: string; owner: string; repo: string }): boolean {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}

/** Why a board does not sync its issues. */
export const ISSUE_SYNC_REASONS = ['no-source', 'no-project', 'untrusted', 'gh-missing', 'offline', 'no-remote'] as const;
export const IssueSyncReason = z.enum(ISSUE_SYNC_REASONS);
export type IssueSyncReason = z.infer<typeof IssueSyncReason>;

/** What the board says when it does not sync (Board settings › Sources, the board header). */
export const ISSUE_SYNC_REASON_TEXT: Record<IssueSyncReason, string> = {
  'no-source': 'Add a GitHub Issues source to bring issues onto this board.',
  'no-project': 'This board is not in a project, so it has no GitHub repository to read issues from.',
  untrusted: 'The project is not trusted, so oIDE does not run gh in it. Trust the project to sync issues.',
  'gh-missing': 'The GitHub CLI (gh) is not installed or not signed in. Install gh and run gh auth login in a terminal.',
  offline: 'You are offline. Issues sync again once you are back online.',
  'no-remote': 'The project has no git remote, so there is no GitHub repository to read issues from.',
};

export const IssueSyncOutcome = z.enum(['ok', 'error', 'unavailable']);
export type IssueSyncOutcome = z.infer<typeof IssueSyncOutcome>;

/** The last sync of a board, as the board shows it. */
export const IssueSyncResult = z.object({
  at: z.number(),
  outcome: IssueSyncOutcome,
  /** Cards added, issues that changed, issues closed (this sync). */
  added: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  closed: z.number().int().nonnegative(),
  /** Open issues with the sources' labels. */
  open: z.number().int().nonnegative(),
  /** gh's message, or why the sync could not run (shown to the user, never sent anywhere). */
  error: z.string().max(400).optional(),
  reason: IssueSyncReason.optional(),
});
export type IssueSyncResult = z.infer<typeof IssueSyncResult>;

export const IssueSyncStatus = z.object({
  boardId: z.string(),
  /** How many sources the board has. */
  sources: z.number().int().nonnegative(),
  /** Why the board does not sync now (none: it can). */
  reason: IssueSyncReason.optional(),
  /** The last sync, if any (kept on this machine only). */
  last: IssueSyncResult.optional(),
  /** Cards linked to an issue on this board. */
  issues: z.number().int().nonnegative(),
  /** Cards whose issue changed on GitHub since their body was taken (Refresh from issue). */
  changedCards: z.array(z.string()).max(2000),
  /** Cards oIDE made from an issue on this machine (Refresh from issue; their pull requests close the issue). */
  importedCards: z.array(z.string()).max(2000),
  /** The next sync this board may run (the 2-minute limit or a back-off after errors). */
  nextAt: z.number().optional(),
  syncing: z.boolean(),
});
export type IssueSyncStatus = z.infer<typeof IssueSyncStatus>;

/** The board's `Issue` property (by name, any case), if any. */
export function issueProperty(board: KanbanBoard): BoardProperty | undefined {
  return board.properties.find((p) => p.name.trim().toLowerCase() === ISSUE_PROPERTY.toLowerCase());
}

/** A card's issue link (the value of the `Issue` property), when it is a GitHub issue URL. */
export function cardIssueUrl(board: KanbanBoard, card: BoardCard): string | undefined {
  const p = issueProperty(board);
  const v = p ? card.props[p.id] : undefined;
  return typeof v === 'string' && parseIssueUrl(v) ? v.trim() : undefined;
}
