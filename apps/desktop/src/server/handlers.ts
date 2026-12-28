import type { IpcRouter } from '../main/ipc/router.js';
import { IpcError } from '../main/ipc/router.js';
import type { MainContext } from '../main/context.js';
import { confirmNative } from '../main/security/confirm.js';
import { isAllowedExternalUrl } from '../main/security/external.js';
import { openLink } from '../main/security/open-link.js';
import { browse } from './browse.js';
import type { WebDialogBroker } from './dialogs.js';
import type { PushService } from './push.js';

/**
 * Web mode's own commands (ADR 0025; `push.*`, ADR 0069) and its versions of main/handlers/shell.ts (Electron-only):
 * `shell.openExternal` only checks the URL here; on success the browser opens it in a new tab
 * (renderer lib/web/bridge.ts), so the server never starts a browser of its own. `shell.openLink`
 * asks the browser to confirm a link off the allow-list (confirmNative's web override) and, when it
 * resolves `opened`, the tab opens it the same way.
 */
export function registerWebHandlers(router: IpcRouter, o: { broker: WebDialogBroker; browseRoot: string; startPath: string; ctx: MainContext; push: PushService }): void {
  router.register('web.dialogAnswer', async ({ id, answer }) => {
    await o.broker.answer(id, answer);
    return { ok: true as const };
  });
  router.register('web.browse', ({ path }) => browse(o.browseRoot, path, o.startPath));
  router.register('push.status', ({ endpoint }) => o.push.status(endpoint));
  router.register('push.subscribe', ({ name, subscription }) => o.push.subscribe(name, subscription));
  router.register('push.remove', ({ id }) => {
    o.push.remove(id);
    return { ok: true as const };
  });
  router.register('push.setVaultAlerts', ({ id, on }) => {
    o.push.setVaultAlerts(id, on);
    return { ok: true as const };
  });
  router.register('push.test', ({ id }) => o.push.test(id));
  router.register('shell.openExternal', ({ url }) => {
    if (!isAllowedExternalUrl(url)) throw new IpcError('Only allow-listed https links can be opened', 'forbidden');
    return { ok: true as const };
  });
  router.register('shell.openLink', ({ url }) => openLink(url, { confirm: (opts) => confirmNative(o.ctx, opts), open: () => undefined }));
  router.register('shell.revealPath', () => {
    throw new IpcError('Showing files in a file manager is not available in the browser.', 'unavailable');
  });
}
