import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { AutopilotError } from '../services/autopilot.js';
import { autopilotRuns } from '../services/autopilot-runs.js';
import { LineChanges } from '../services/line-changes.js';
import type { Services } from '../services/index.js';

const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (err) {
    if (err instanceof AutopilotError) throw new IpcError(err.message, err.code);
    throw err;
  }
};

/**
 * autopilot.* (ADR 0039). The user's path only: no MCP tool or extension API reaches the switch, the
 * Pause or the limits. Switching a board on asks the person in a native dialog the first time.
 */
export function registerAutopilotHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  router.register('autopilot.status', (input) => wrap(s.autopilot.status(input?.boardId)));
  router.register('autopilot.setEnabled', ({ boardId, enabled }) => wrap(s.autopilot.setEnabled(boardId, enabled)));
  router.register('autopilot.pause', ({ paused }) => wrap(s.autopilot.setPaused(paused)));
  router.register('autopilot.checkMain', ({ boardId }) => wrap(s.autopilot.checkMain(boardId)));
  // Triage again: the person's answer to a triage problem (ADR 0057); evaluates at once, never in a loop.
  router.register('autopilot.triageAgain', ({ boardId }) => wrap(s.autopilot.triageAgain(boardId)));
  // Past runs on the line (autopilot.md › Past runs): read from the local store, titles to this window only.
  router.register('autopilot.runs', (input) => autopilotRuns(s.store, input));
  // The line's setting changes (screen-autopilot.md › Before and after): typed values from the local store, this window only.
  router.register('autopilot.lineChanges', (input) => new LineChanges(s.store.ui.kv).list(input?.projectId));
}
