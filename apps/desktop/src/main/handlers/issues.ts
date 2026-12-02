import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { IssueSyncError } from '../services/issue-sync.js';
import type { Services } from '../services/index.js';

const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (err) {
    if (err instanceof IssueSyncError) throw new IpcError(err.message, err.code);
    if (err instanceof Error && /^Unknown artifact/.test(err.message)) throw new IpcError(err.message, 'not_found');
    throw err;
  }
};

/**
 * issues.* (kanban-boards.md › Sources): GitHub issues as board cards, read with the user's own gh. The
 * user's path only: sources are set with `artifacts.boardApply` (`set_sources`, refused from agents),
 * and no MCP tool or extension API reaches Sync now or Refresh from issue.
 */
export function registerIssueHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  router.register('issues.status', ({ boardId }) => wrap(s.issueSync.status(boardId)));
  router.register('issues.sync', ({ boardId }) => wrap(s.issueSync.sync(boardId, 'manual')));
  router.register('issues.refreshCard', ({ boardId, cardId }) => wrap(s.issueSync.refreshCard(boardId, cardId)));
}
