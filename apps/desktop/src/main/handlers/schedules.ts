import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { ScheduleError } from '../services/schedules.js';
import type { Services } from '../services/index.js';

const wrap = async <T>(p: Promise<T>): Promise<T> => {
  try {
    return await p;
  } catch (err) {
    if (err instanceof ScheduleError) throw new IpcError(err.message, err.code);
    throw err;
  }
};

/**
 * schedules.* (ADR 0039, Schedules). The user's path only: no MCP tool, extension API or repository
 * file creates, changes or runs a schedule. The first switch-on asks the person in a native dialog.
 */
export function registerScheduleHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  router.register('schedules.list', () => Promise.resolve(s.schedules.list()));
  router.register('schedules.save', (input) => wrap(s.schedules.save(input)));
  router.register('schedules.delete', async ({ id }) => {
    await wrap(s.schedules.delete(id));
    return { ok: true as const };
  });
  router.register('schedules.setEnabled', ({ id, enabled }) => wrap(s.schedules.setEnabled(id, enabled)));
  router.register('schedules.runNow', ({ id }) => wrap(s.schedules.runNow(id)));
}
