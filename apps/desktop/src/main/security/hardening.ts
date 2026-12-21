import { app, session, shell, type WebContents } from 'electron';
import { publicPageUrl, sameCaptureOrigin } from '@oide/protocol';
import { isAllowedExternalUrl } from './external.js';
import { buildCsp } from './csp.js';
import { permissionAllowed } from './permissions.js';
import { NO_NETWORK_PROXY, previewProxy } from './proxy.js';

export { NO_NETWORK_PROXY, previewProxy } from './proxy.js';

let proxyQueue: Promise<void> = Promise.resolve();
/** Apply `previewProxy(hosts)` to the default session; calls run in order, so the last one wins. */
export function setPreviewHosts(hosts: readonly string[]): Promise<void> {
  const config = previewProxy(hosts);
  proxyQueue = proxyQueue.catch(() => undefined).then(() => session.defaultSession.setProxy(config));
  return proxyQueue;
}

/**
 * webContents that never open anything in the system browser: the hidden windows that snapshot
 * artifact pages for grid thumbnails load the page as their top-level document, so a script setting
 * `location` there would otherwise reach `openExternal` with no user gesture. Their navigation and
 * window.open are still refused.
 */
const noExternalOpen = new WeakSet<WebContents>();
export function blockExternalOpen(contents: WebContents): void {
  noExternalOpen.add(contents);
}

/**
 * The hidden windows that capture a project's dev-server page (ADR 0041): the page may navigate and
 * redirect within the origin it was opened on (a SPA's own /login), never anywhere else, and never
 * opens the system browser. The capture window cuts the capture off when it tries (page-capture-window.ts).
 */
const captureRules = new WeakMap<WebContents, (url: string) => boolean>();
export function allowCaptureOrigin(contents: WebContents, origin: string): void {
  noExternalOpen.add(contents);
  captureRules.set(contents, (url) => sameCaptureOrigin(origin, url));
}

/**
 * The hidden window that opens a public page for a research agent's `web_capture` (ADR 0062): the page
 * may navigate and redirect to other public https pages (`publicPageUrl`), never anywhere else, and
 * never opens the system browser. The research window cuts the capture off when it tries.
 */
export function allowPublicPages(contents: WebContents): void {
  noExternalOpen.add(contents);
  captureRules.set(contents, (url) => publicPageUrl(url).ok);
}

/**
 * Process-wide Electron hardening: every webContents (current and future) refuses navigation away
 * from the app, refuses window.open and <webview>, and opens allow-listed https links in the
 * system browser. Permissions are denied except clipboard writes (and clipboard reads and the microphone, audio only, by the app page: permissions.ts).
 */
export async function hardenApp(opts: { isAppUrl: (url: string) => boolean; dev: boolean }): Promise<void> {
  const guard = (contents: WebContents) => {
    const openIfAllowed = (url: string) => {
      if (!noExternalOpen.has(contents) && isAllowedExternalUrl(url)) void shell.openExternal(url);
    };
    // SEC-18: CSP's connect-src does not cover WebRTC; an artifact preview could otherwise leak
    // data to a STUN/TURN host. oIDE uses no WebRTC, so UDP and non-proxied candidates are off.
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.setWindowOpenHandler(({ url }) => {
      openIfAllowed(url);
      return { action: 'deny' };
    });
    const onNavigate = (event: Electron.Event, url: string) => {
      const capture = captureRules.get(contents);
      if (capture !== undefined) {
        if (!capture(url)) event.preventDefault();
        return;
      }
      if (opts.isAppUrl(url)) return;
      event.preventDefault();
      openIfAllowed(url);
    };
    contents.on('will-navigate', onNavigate);
    contents.on('will-redirect', onNavigate);
    contents.on('will-attach-webview', (event) => event.preventDefault());
  };

  app.on('web-contents-created', (_e, contents) => guard(contents));

  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(permissionAllowed(permission, details, opts.isAppUrl)),
  );
  ses.setPermissionCheckHandler((_wc, permission, _origin, details) => permissionAllowed(permission, details, opts.isAppUrl));
  await ses.setProxy({ ...NO_NETWORK_PROXY });

  // Header CSP for http(s) responses (the dev server). Packaged builds load file:// where the
  // <meta> tag injected at build time applies.
  const csp = buildCsp({ dev: opts.dev });
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    if (details.resourceType === 'mainFrame' && opts.isAppUrl(details.url)) {
      headers['Content-Security-Policy'] = [csp];
    }
    callback({ responseHeaders: headers });
  });
}
