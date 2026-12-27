import { IpcError } from '../ipc/router.js';
import type { ConfirmOptions } from './confirm.js';
import { dialogOrigin, safeDialogText } from './confirm.js';
import { isAllowedExternalUrl } from './external.js';

/**
 * `shell.openLink`: a link the user clicked in chat (agent Markdown). Agents write any URL, so the
 * allow-list alone would turn most clicks into nothing. Allow-listed URLs open at once; any other
 * http(s) URL opens only after main's own confirmation (a renderer-side confirm proves nothing),
 * which shows the site and the whole URL. Other schemes and URLs with credentials are refused.
 */
export interface OpenLinkDeps {
  /** Main's native confirmation (`confirmNative`), or the browser's in web mode. */
  confirm(opts: ConfirmOptions): Promise<boolean>;
  /** Open in the system browser; web mode leaves this to the tab (renderer lib/web/bridge.ts). */
  open(url: string): Promise<void> | void;
}

export function isOpenableLink(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
}

/** `openLink` asks before it opens this URL: it can be opened, and is not on the allow-list. */
export function openLinkAsks(url: string): boolean {
  return isOpenableLink(url) && !isAllowedExternalUrl(url);
}

export function openLinkPrompt(url: string): ConfirmOptions {
  const site = dialogOrigin(url) ?? safeDialogText(url);
  return {
    title: 'Open link?',
    message: `Open this link in your browser?`,
    detail: `Site: ${site}\n\n${safeDialogText(url)}\n\nThis site is not on oIDE's list of known sites. Open links only from sources you trust.`,
    confirmLabel: 'Open link',
  };
}

export async function openLink(url: string, deps: OpenLinkDeps): Promise<{ opened: boolean; asked: boolean }> {
  if (!isOpenableLink(url)) throw new IpcError('Only http and https links can be opened', 'forbidden');
  if (!openLinkAsks(url)) {
    await deps.open(url);
    return { opened: true, asked: false };
  }
  if (!(await deps.confirm(openLinkPrompt(url)))) return { opened: false, asked: true };
  await deps.open(url);
  return { opened: true, asked: true };
}
