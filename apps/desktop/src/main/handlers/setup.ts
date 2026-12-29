import type { MainContext } from '../context.js';
import type { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';

/** setup.* (ADR 0070): first-run setup's answers and progress, the same for every window, on desktop and web. */
export function registerSetupHandlers(router: IpcRouter, { setup, openFiles, platform }: Pick<Services, 'setup'> & { openFiles: Pick<Services['openFiles'], 'waiting'>; platform: Pick<Services['platform'], 'openSetup'> }, ctx: Pick<MainContext, 'windowOf'>): void {
  router.register('setup.get', () => setup.get());
  router.register('setup.update', (input) => setup.update(input));
  router.register('setup.claimOpen', async ({ taken }, meta) => {
    // The e2e opens every window on a step itself (OIDE_E2E_SETUP).
    if (platform.openSetup) return false;
    // On the web server index.ts says when a tab is gone.
    const by = meta.tab ?? `window-${meta.senderId}`;
    const opens = setup.claimOpen(by, (await openFiles.waiting()) || taken);
    if (opens) ctx.windowOf?.(meta.senderId)?.onGone(() => setup.windowGone(by));
    return opens;
  });
}
