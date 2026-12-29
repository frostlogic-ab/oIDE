import type { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** setup.* (ADR 0070): first-run setup's answers and progress, the same for every window, on desktop and web. */
export function registerSetupHandlers(router: IpcRouter, { setup }: Pick<Services, 'setup'>): void {
  router.register('setup.get', () => setup.get());
  router.register('setup.update', (input) => setup.update(input));
  router.register('setup.claimOpen', () => setup.claimOpen());
}
