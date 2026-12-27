import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { LocalLandingError } from '../services/local-landing.js';
import type { Services } from '../services/index.js';

/**
 * landing.* (ADR 0038 amendment 2026-12-02): the local merge queue's state, its Pause, Try again
 * after a refused push, and the toast's Revert this merge. The user's path only: no MCP tool or extension API reaches them. The switch itself
 * is a setting (`agents.landing.localMerge`), confirmed in main.
 */
export function registerLandingHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  router.register('landing.status', () => s.localLanding.status());
  router.register('landing.pause', ({ paused }) => s.localLanding.setPaused(paused));
  router.register('landing.retry', ({ projectId }) => s.localLanding.retryPush(projectId));
  router.register('landing.revert', async ({ mergeId }) => {
    try {
      return await s.localLanding.revert(mergeId);
    } catch (err) {
      if (err instanceof LocalLandingError) throw new IpcError(err.message, err.code);
      throw err;
    }
  });
}
