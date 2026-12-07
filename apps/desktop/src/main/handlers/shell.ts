import { shell } from 'electron';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { confirmNative } from '../security/confirm.js';
import { isAllowedExternalUrl } from '../security/external.js';
import { openLink } from '../security/open-link.js';
import type { Services } from '../services/index.js';

export function registerShellHandlers(router: IpcRouter, _services: Services, ctx: MainContext): void {
  router.register('shell.openExternal', async ({ url }) => {
    if (!isAllowedExternalUrl(url)) throw new IpcError('Only allow-listed https links can be opened', 'forbidden');
    await shell.openExternal(url);
    return { ok: true as const };
  });

  // Chat links: allow-listed ones open at once, any other http(s) link after a native confirmation.
  router.register('shell.openLink', ({ url }) => openLink(url, { confirm: (o) => confirmNative(ctx, o), open: (u) => shell.openExternal(u) }));

  router.register('shell.revealPath', ({ path }) => {
    const real = ctx.roots.assertAllowed(path);
    shell.showItemInFolder(real);
    return { ok: true as const };
  });
}
