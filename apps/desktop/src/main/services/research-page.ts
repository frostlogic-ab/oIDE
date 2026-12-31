import { publicPageUrl } from '@oide/protocol';

/**
 * The page rules of `web_capture` (ADR 0062) that the desktop's hidden window (page-capture-window.ts) and the web
 * server's headless Chromium (server/web-capture.ts) share: which requests go out, the CSP every page gets, how the
 * page is read, and the agent's sentences. No Electron here: the web server is plain Node.
 */

/** The response CSP added to every page of a capture (with the page's own, never instead). */
export const CAPTURE_SANDBOX_CSP = 'sandbox allow-scripts allow-same-origin';

/** Requests of a research capture: the page and frames over https, subresources over https or wss, `data:` and `blob:` inside the page. Nothing else. */
export function researchRequestAllowed(url: string, resourceType: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username || u.password) return false;
  if (resourceType === 'mainFrame') return publicPageUrl(url).ok;
  if (u.protocol === 'data:' || u.protocol === 'blob:') return resourceType !== 'subFrame';
  if (resourceType === 'subFrame') return u.protocol === 'https:';
  return u.protocol === 'https:' || u.protocol === 'wss:';
}

/** Bounded reads of a hostile page, run in an isolated world: a `RawWebPage` without its URL. */
export const PAGE_READ_SCRIPT = `(() => {
  const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
  const body = document.body;
  const links = [];
  const anchors = document.links ? Array.prototype.slice.call(document.links, 0, 2000) : [];
  for (const a of anchors) links.push({ text: cut(a.innerText || a.textContent, 1000), href: cut(a.href, 2100) });
  return { title: cut(document.title, 2000), text: body ? cut(body.innerText, 200000) : '', links };
})()`;

/** The page left the public web (`publicPageUrl`): the capture ends with this. */
export const RESEARCH_OFF_LIMITS = 'The page tried to open something that is not a public https page (another scheme, a port, an IP address or a local name), so oIDE cut the capture off.';

/** The agent's sentence for a main-frame load error of a public page (Chromium net error codes). */
export function researchLoadFailed(code: number): string {
  if (code === -130 || code === -111 || code === -127 || code === -336) return 'oIDE refused to connect: the host does not resolve to a public address, or the page asked for something that is not https on port 443.';
  if (code === -105 || code === -137) return 'The host name does not resolve.';
  if (code >= -219 && code <= -200) return `The site's certificate is not valid (error ${code}).`;
  return `The page did not load (error ${code}).`;
}
