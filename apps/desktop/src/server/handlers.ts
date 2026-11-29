import type { IpcRouter } from '../main/ipc/router.js';
import { IpcError } from '../main/ipc/router.js';
import { isAllowedExternalUrl } from '../main/security/external.js';
import { browse } from './browse.js';
import type { WebDialogBroker } from './dialogs.js';

/**
 * Web mode's own commands (ADR 0024) and its versions of main/handlers/shell.ts (Electron-only):
 * `shell.openExternal` only checks the URL here; on success the browser opens it in a new tab
 * (renderer lib/web/bridge.ts), so the server never starts a browser of its own.
 */
export function registerWebHandlers(router: IpcRouter, o: { broker: WebDialogBroker; browseRoot: string; startPath: string }): void {
  router.register('web.dialogAnswer', async ({ id, answer }) => {
    await o.broker.answer(id, answer);
    return { ok: true as const };
  });
  router.register('web.browse', ({ path }) => browse(o.browseRoot, path, o.startPath));
  router.register('shell.openExternal', ({ url }) => {
    if (!isAllowedExternalUrl(url)) throw new IpcError('Only allow-listed https links can be opened', 'forbidden');
    return { ok: true as const };
  });
  router.register('shell.revealPath', () => {
    throw new IpcError('Showing files in a file manager is not available in the browser.', 'unavailable');
  });
}
