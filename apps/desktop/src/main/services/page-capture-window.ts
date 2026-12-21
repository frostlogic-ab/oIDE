import { BrowserWindow, session, type Session, type WebContents } from 'electron';
import { ARTIFACT_EXPORT_LIMITS, ATTACHMENT_LIMITS, EVIDENCE_LIMITS, publicPageUrl, sameCaptureOrigin, WEB_CAPTURE_LIMITS } from '@oide/protocol';
import { allowCaptureOrigin, allowPublicPages, blockExternalOpen } from '../security/hardening.js';
import { ResearchProxy } from '../security/research-proxy.js';
import { ARTIFACT_SCHEME } from './artifact-scheme.js';
import { NO_NETWORK_PROXY } from '../security/proxy.js';
import type { ExportRenderOutcome, ExportRenderRequest } from './artifact-export.js';
import type { CaptureOutcome, CaptureRequest, RawWebPage } from './page-capture.js';

/**
 * The hidden window that renders a page of the project's dev server for `capture_page` (ADR 0041).
 * The page is the project's own code, possibly written by the agent: it is treated as hostile.
 *
 * - The window: offscreen, never shown; `contextIsolation`, `sandbox`, no Node, `webSecurity` on,
 *   no preload, no devtools, no `<webview>`.
 * - Its own in-memory session (`session.fromPartition('oide-capture')`, no `persist:`), used by nothing
 *   else and wiped (storage, cache, auth, host cache, open connections) before and after every capture,
 *   so no cookies, storage or permissions are shared with the app or with another capture. One session
 *   is reused because Electron never frees a partition; captures run one at a time.
 *   Every permission is denied, every download cancelled, and the session's network ends at loopback
 *   (the same dead proxy as the app's session, SEC-33): the page cannot load or send anything off
 *   this computer.
 * - Dialogs are off (`disableDialogs`) and service workers cannot register (their script requests are
 *   cancelled), so every document comes through webRequest.
 * - Each response of the page gets a CSP `sandbox` (scripts and same-origin kept, no modals, popups,
 *   downloads, forms to other targets or top navigation by frames), so alert/confirm/print cannot stall
 *   or show a dialog; `window.open` is refused as well.
 * - It may navigate or redirect only within the origin it was opened on; anything else cuts the
 *   capture off and is reported (`refused`). Frames load only from that origin, and every other
 *   request only from loopback (`captureRequestAllowed`).
 * - EVIDENCE_LIMITS.timeoutMs to load and settle, and the image is at most maxWidth x maxHeight.
 */

/** After load: time for a dev server's app to render, and for fonts and images to paint. */
const SETTLE_MS = 1000;
/** After resizing for a full-page capture. */
const RESIZE_SETTLE_MS = 300;
/** The response CSP added to every page of the capture session (with the page's own, never instead). */
export const CAPTURE_SANDBOX_CSP = 'sandbox allow-scripts allow-same-origin';

/** webPreferences of every hidden window that renders a page (design thumbnails and captures). */
export const HIDDEN_PAGE_PREFERENCES = {
  offscreen: true,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
  devTools: false,
  backgroundThrottling: false,
  navigateOnDragDrop: false,
  // No alert / confirm / prompt box from a hidden page, whatever its CSP says.
  disableDialogs: true,
} as const;

const captureWindows = new Set<BrowserWindow>();

/** Hosts a capture's subresources may come from (as the URL parser writes them). */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Which requests of a capture go out: the page and every frame only from the first origin (a dev page
 * cannot frame another local service into the screenshot); other subresources (scripts, styles,
 * images, fetch, the dev server's websocket) only from loopback, so an API on another local port still
 * answers. `data:` and `blob:` stay inside the page. Everything else is cancelled.
 */
export function captureRequestAllowed(first: URL, url: string, resourceType: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === 'data:' || u.protocol === 'blob:') return resourceType !== 'mainFrame' && resourceType !== 'subFrame';
  if (resourceType === 'mainFrame' || resourceType === 'subFrame') return sameCaptureOrigin(first, url);
  return ['http:', 'ws:'].includes(u.protocol) && LOOPBACK_HOSTS.has(u.hostname.toLowerCase()) && !u.username && !u.password;
}

/** The capture session, made once; `capturing` is the first URL of the capture running now (none: every request is cancelled). */
let captureSes: Session | undefined;
let capturing: URL | undefined;
let captureChain: Promise<unknown> = Promise.resolve();

/** The in-memory capture session, with nothing allowed. Created on first use. */
export async function captureSession(): Promise<Session> {
  if (captureSes) return captureSes;
  const ses = session.fromPartition('oide-capture', { cache: false });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event, item) => {
    event.preventDefault();
    item.cancel();
  });
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !capturing || !captureRequestAllowed(capturing, details.url, details.resourceType) }));
  // No service workers: a response a worker builds never passes through webRequest, so it would carry
  // no CSP sandbox. Their script requests carry `Service-Worker: script` and are cancelled.
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const sw = Object.entries(details.requestHeaders).some(([k, v]) => k.toLowerCase() === 'service-worker' && String(v).toLowerCase() === 'script');
    callback(sw ? { cancel: true } : { requestHeaders: details.requestHeaders });
  });
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
      const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
      headers[key] = [...(headers[key] ?? []), CAPTURE_SANDBOX_CSP];
    }
    callback({ responseHeaders: headers });
  });
  // Loopback is bypassed implicitly by Chromium; every other host goes to a proxy that does not exist.
  await ses.setProxy({ ...NO_NETWORK_PROXY });
  captureSes = ses;
  return ses;
}

/** Longest a wipe may take: one that never settles must not stall every later capture. */
const WIPE_TIMEOUT_MS = 5000;

/** Everything a page left in the capture session: storage (cookies, local storage, IndexedDB, service workers), cache, auth, open sockets. */
async function wipe(ses: Session): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    Promise.allSettled([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache(), ses.clearHostResolverCache(), ses.closeAllConnections()]).then(() => true),
    new Promise<boolean>((r) => (timer = setTimeout(() => r(false), WIPE_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  return done;
}

/** Render `req.url` in a hidden window and return a PNG of it (`Platform.capturePage`). One capture at a time. */
export function captureLoopbackPage(req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  const run = () => captureOnce(req, signal);
  const next = captureChain.then(run, run);
  captureChain = next.catch(() => undefined);
  return next;
}

async function captureOnce(req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  const first = new URL(req.url);
  const ses = await captureSession();
  // A page must never find what an earlier one left: no clean session, no capture.
  if (!(await wipe(ses))) return { ok: false, reason: 'error', message: 'oIDE could not clear the capture session. Try again.' };
  capturing = first;
  try {
    return await renderOnce(ses, first, req, signal);
  } finally {
    capturing = undefined;
    await wipe(ses);
  }
}

function renderOnce(ses: Session, first: URL, req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  return renderHidden(req, signal, {
    session: ses,
    guard: (wc, finish) => {
      // hardening.ts lets this window navigate within its first origin only, and never opens the system browser.
      allowCaptureOrigin(wc, first.origin);
      guardCaptureContents(wc, first, () =>
        finish({ ok: false, reason: 'refused', message: `The page tried to leave ${first.origin} (a redirect or navigation to another site or port), so oIDE cut the capture off. Capture a page that stays on your dev server.` }),
      );
    },
    loadFailed: (code) => (code === -102 ? `Nothing answered at ${first.origin}. Start the dev server first, then capture again.` : `The page did not load (error ${code}).`),
  });
}

/**
 * `web_capture` (ADR 0062, security.md › Research browser): a public https page for a research agent.
 * The page is a stranger's code from the open web: it is treated as hostile, and nothing local may be
 * reachable from it.
 *
 * - The window: the same hidden, offscreen window as `capture_page` (`HIDDEN_PAGE_PREFERENCES`:
 *   `contextIsolation`, `sandbox`, no Node, `webSecurity` on, no preload, no devtools, no `<webview>`,
 *   no dialogs).
 * - Its own in-memory session (`session.fromPartition('oide-research')`, no `persist:`), used by nothing
 *   else, wiped (storage, cache, auth, host cache, open connections) before and after every capture.
 *   Every permission is denied, every download cancelled, service workers cannot register, and every
 *   page and frame gets `CAPTURE_SANDBOX_CSP` on top of its own CSP. A client certificate is never sent.
 * - Its network: every request through the research proxy (`ResearchProxy`, research-proxy.ts) with
 *   loopback not bypassed (`<-loopback>`), and WebRTC limited to proxied traffic. The proxy takes only
 *   `CONNECT <host>:443`, resolves the host itself and connects only to the public address it checked,
 *   and only while this capture runs. Requests that are not https, wss, data: or blob: are cancelled
 *   before they reach it (`researchRequestAllowed`).
 * - The top page may redirect and navigate to other public https pages (`publicPageUrl`); anything else
 *   cuts the capture off (`refused`). `window.open`, webviews and the system browser are refused.
 * - WEB_CAPTURE_LIMITS.timeoutMs to load and settle; one capture at a time, on the capture chain.
 * - After the screenshot, main reads the title, the visible text and the links in an isolated world (the
 *   page's scripts cannot change what that code sees of the language), bounded; page-capture.ts cuts them
 *   to WEB_CAPTURE_LIMITS.
 */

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

/** The research proxy: started on first use, refuses everything while no web capture runs. */
let researchProxy: ResearchProxy | undefined;
let researchSes: Session | undefined;
let researching = false;
/** Bounded reads of a hostile page, in an isolated world. */
const RESEARCH_WORLD_ID = 1062;
const PAGE_READ_SCRIPT = `(() => {
  const cut = (v, n) => String(v == null ? '' : v).slice(0, n);
  const body = document.body;
  const links = [];
  const anchors = document.links ? Array.prototype.slice.call(document.links, 0, 2000) : [];
  for (const a of anchors) links.push({ text: cut(a.innerText || a.textContent, 1000), href: cut(a.href, 2100) });
  return { title: cut(document.title, 2000), text: body ? cut(body.innerText, 200000) : '', links };
})()`;

/** The research session, with nothing allowed and every connection through the research proxy. Created on first use. */
export async function researchSession(): Promise<Session> {
  if (researchSes) return researchSes;
  researchProxy ??= new ResearchProxy({ active: () => researching });
  const port = await researchProxy.start();
  const ses = session.fromPartition('oide-research', { cache: false });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event, item) => {
    event.preventDefault();
    item.cancel();
  });
  ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !researching || !researchRequestAllowed(details.url, details.resourceType) }));
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const sw = Object.entries(details.requestHeaders).some(([k, v]) => k.toLowerCase() === 'service-worker' && String(v).toLowerCase() === 'script');
    callback(sw ? { cancel: true } : { requestHeaders: details.requestHeaders });
  });
  ses.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
      const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy';
      headers[key] = [...(headers[key] ?? []), CAPTURE_SANDBOX_CSP];
    }
    callback({ responseHeaders: headers });
  });
  // Every connection, loopback included (`<-loopback>` removes Chromium's implicit bypass), goes to the research proxy.
  await ses.setProxy({ mode: 'fixed_servers', proxyRules: `http://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
  researchSes = ses;
  return ses;
}

/** Render a public https page for `web_capture` and return a PNG of it with its title, text and links. One capture at a time. */
export function capturePublicPage(req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  const run = () => researchOnce(req, signal);
  const next = captureChain.then(run, run);
  captureChain = next.catch(() => undefined);
  return next;
}

async function researchOnce(req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  const checked = publicPageUrl(req.url);
  if (!checked.ok) return { ok: false, reason: 'refused', message: checked.reason };
  const ses = await researchSession();
  if (!(await wipe(ses))) return { ok: false, reason: 'error', message: 'oIDE could not clear the research session. Try again.' };
  researching = true;
  try {
    return await openHiddenPage<{ ok: true; png: Buffer; width: number; height: number; page: RawWebPage }>({ ...req, url: checked.url.href }, signal, {
      session: ses,
      timeoutMs: WEB_CAPTURE_LIMITS.timeoutMs,
      guard: (wc, finish) => {
        // hardening.ts lets this window navigate to public https pages only, and never opens the system browser.
        allowPublicPages(wc);
        guardResearchContents(wc, () => finish({ ok: false, reason: 'refused', message: 'The page tried to open something that is not a public https page (another scheme, a port, an IP address or a local name), so oIDE cut the capture off.' }));
      },
      loadFailed: (code) => researchLoadFailed(code),
      settled: async (win, wc, alive) => {
        if (req.fullPage) await growToPage(win, wc, req.width, req.height, EVIDENCE_LIMITS.maxHeight, alive);
        if (!alive()) return undefined;
        const img = await wc.capturePage();
        if (!alive()) return undefined;
        if (img.isEmpty()) return { ok: false, reason: 'error', message: 'The page rendered nothing.' };
        const png = fitPng(img);
        if (!png) return { ok: false, reason: 'error', message: 'The screenshot is too large to keep.' };
        const read: unknown = await wc.executeJavaScriptInIsolatedWorld(RESEARCH_WORLD_ID, [{ code: PAGE_READ_SCRIPT }], false).catch(() => undefined);
        if (!alive()) return undefined;
        const raw = read && typeof read === 'object' ? (read as RawWebPage) : {};
        return { ok: true, ...png, page: { title: raw.title, text: raw.text, links: raw.links, url: wc.getURL() } };
      },
    });
  } finally {
    researching = false;
    researchProxy?.closeTunnels();
    await wipe(ses);
  }
}

/** The agent's sentence for a main-frame load error of a public page (Chromium net error codes). */
function researchLoadFailed(code: number): string {
  if (code === -130 || code === -111 || code === -127 || code === -336) return 'oIDE refused to connect: the host does not resolve to a public address, or the page asked for something that is not https on port 443.';
  if (code === -105 || code === -137) return 'The host name does not resolve.';
  if (code >= -219 && code <= -200) return `The site's certificate is not valid (error ${code}).`;
  return `The page did not load (error ${code}).`;
}

/**
 * The research window's own navigation rules, on top of hardening.ts: no window.open, no webviews, no
 * client certificate; the top page goes only to public https pages (`offLimits` ends the capture); frames
 * only to https (the proxy decides where), `about:blank` or `about:srcdoc`. WebRTC only through the proxy.
 */
export function guardResearchContents(wc: WebContents, offLimits: () => void): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  wc.on('select-client-certificate', (event, _url, _list, callback) => {
    // No certificate: the page never learns who the person is (Electron would otherwise pick the first one).
    event.preventDefault();
    (callback as (certificate?: Electron.Certificate) => void)();
  });
  wc.on('will-navigate', (event, url) => {
    if (publicPageUrl(url).ok) return;
    event.preventDefault();
    offLimits();
  });
  wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (isMainFrame === false ? researchRequestAllowed(url, 'subFrame') : publicPageUrl(url).ok) return;
    event.preventDefault();
    if (isMainFrame !== false) offLimits();
  });
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument && !publicPageUrl(details.url).ok) offLimits();
  });
  wc.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return;
    if (details.url === 'about:blank' || details.url === 'about:srcdoc' || researchRequestAllowed(details.url, 'subFrame')) return;
    details.preventDefault();
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

/**
 * `artifact_capture` (ADR 0041, amendment 2026-12-08): render a page of a design artifact,
 * `oide-artifact://<id>/<page>`, as the design thumbnails do (`snapshotArtifactPage`): the default
 * session, so the page is served by the same oide-artifact:// handler with the artifact's own CSP
 * (`cspFor`: no network but the hosts the user allowed, `sandbox allow-scripts`), with the same hardened
 * preferences. It may not navigate, open windows or reach the system browser. Main built the URL from
 * the calling agent's own artifact (page-capture.ts); anything that is not an oide-artifact:// URL is refused.
 */
export function captureArtifactPage(req: CaptureRequest, signal?: AbortSignal): Promise<CaptureOutcome> {
  const url = artifactPageUrl(req.url);
  if (!url) return Promise.resolve({ ok: false, reason: 'refused', message: 'Not a page of an artifact.' });
  const run = () =>
    renderHidden({ ...req, url: url.href }, signal, {
      guard: guardArtifactContents,
      loadFailed: (code) => (code === -6 ? 'This page is not a file of the design (its current version).' : `The page did not load (error ${code}).`),
    });
  const next = captureChain.then(run, run);
  captureChain = next.catch(() => undefined);
  return next;
}

/** The URL when it is an `oide-artifact://` page, else undefined (nothing else is ever rendered for an artifact). */
function artifactPageUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === `${ARTIFACT_SCHEME}:` ? url : undefined;
  } catch {
    return undefined;
  }
}

/** An artifact page is the window's top document: it may not navigate, open windows, attach webviews or reach the system browser. */
function guardArtifactContents(wc: WebContents): void {
  blockExternalOpen(wc);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.on('will-redirect', (e) => e.preventDefault());
  wc.on('will-attach-webview', (e) => e.preventDefault());
}

/** A render that failed (or was cut off): why, in a sentence for the agent or the person. */
export type HiddenFailure = { ok: false; reason: 'refused' | 'timeout' | 'error'; message: string };

/** Longest an export may take to load, settle and render (a big page, a PDF). */
const EXPORT_TIMEOUT_MS = 30_000;
/** CSS pixels per inch: the PDF page is the rendered page's size. */
const CSS_PX_PER_INCH = 96;

/**
 * A design's More actions › Export (artifacts.export): render a page of the design, `oide-artifact://<id>/<page>`,
 * in the same hidden window as `captureArtifactPage` (default session, so the artifact's own CSP; the
 * same hardened preferences; no navigation, windows or system browser), then return a PNG of it at its
 * CSS size (`capturePage`), or a one-page PDF of the same size (`printToPDF`, backgrounds printed, no
 * margins). A 2× PNG (`scale`) is drawn again at twice the pixels through main's own DevTools protocol
 * client on that window (`Page.captureScreenshot` with a clip scale: the layout stays at the CSS size; a
 * zoom factor would stick to the artifact's origin for every window). Anything that is not an
 * oide-artifact:// URL is refused. One render at a time, with captures.
 */
export function exportArtifactPage(req: ExportRenderRequest, signal?: AbortSignal): Promise<ExportRenderOutcome> {
  const url = artifactPageUrl(req.url);
  if (!url) return Promise.resolve({ ok: false, reason: 'refused', message: 'Not a page of an artifact.' });
  const run = () =>
    openHiddenPage<{ ok: true; data: Buffer }>({ url: url.href, width: req.width, height: req.height }, signal, {
      guard: guardArtifactContents,
      loadFailed: (code) => (code === -6 ? 'This page is not a file of the design (its current version).' : `The page did not load (error ${code}).`),
      timeoutMs: EXPORT_TIMEOUT_MS,
      settled: async (win, wc, alive) => {
        const height = req.fullPage ? await growToPage(win, wc, req.width, req.height, ARTIFACT_EXPORT_LIMITS.fullPageHeight, alive) : req.height;
        if (!alive()) return undefined;
        if (req.as === 'pdf') {
          const data = await wc.printToPDF({
            printBackground: true,
            preferCSSPageSize: false,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            pageSize: { width: req.width / CSS_PX_PER_INCH, height: height / CSS_PX_PER_INCH },
          });
          return data.length ? { ok: true, data } : { ok: false, reason: 'error', message: 'The page printed nothing.' };
        }
        if (req.scale > 1) {
          const data = await scaledPng(wc, req.width, height, req.scale);
          return data.length ? { ok: true, data } : { ok: false, reason: 'error', message: 'The page rendered nothing.' };
        }
        const img = await wc.capturePage();
        if (img.isEmpty()) return { ok: false, reason: 'error', message: 'The page rendered nothing.' };
        return { ok: true, data: img.toPNG() };
      },
    });
  const next = captureChain.then(run, run);
  captureChain = next.catch(() => undefined);
  return next;
}

/**
 * A PNG of the page's top `width` x `height` CSS pixels at `scale` pixels each, through main's own
 * DevTools protocol client on the hidden window (the page cannot reach it). Detached again after.
 */
async function scaledPng(wc: WebContents, width: number, height: number, scale: number): Promise<Buffer> {
  const dbg = wc.debugger;
  const attached = dbg.isAttached();
  if (!attached) dbg.attach('1.3');
  try {
    const shot = (await dbg.sendCommand('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale }, captureBeyondViewport: false })) as { data?: unknown };
    return typeof shot.data === 'string' ? Buffer.from(shot.data, 'base64') : Buffer.alloc(0);
  } finally {
    if (!attached && !wc.isDestroyed() && dbg.isAttached()) dbg.detach();
  }
}

interface HiddenRender {
  /** None: the default session (artifact pages, served by its oide-artifact:// handler). */
  session?: Session;
  /** Navigation and window rules of the page, set before it loads; `finish` ends the capture. */
  guard(wc: WebContents, finish: (r: HiddenFailure) => void): void;
  /** The agent's sentence for a main-frame load error (a Chromium net error code). */
  loadFailed(code: number): string;
}

/** Render `req.url` in a hidden, offscreen window and return a PNG of it within the evidence limits. */
function renderHidden(req: CaptureRequest, signal: AbortSignal | undefined, how: HiddenRender): Promise<CaptureOutcome> {
  return openHiddenPage<{ ok: true; png: Buffer; width: number; height: number }>(req, signal, {
    ...how,
    timeoutMs: EVIDENCE_LIMITS.timeoutMs,
    settled: async (win, wc, alive) => {
      if (req.fullPage) await growToPage(win, wc, req.width, req.height, EVIDENCE_LIMITS.maxHeight, alive);
      if (!alive()) return undefined;
      const img = await wc.capturePage();
      if (!alive()) return undefined;
      if (img.isEmpty()) return { ok: false, reason: 'error', message: 'The page rendered nothing.' };
      const png = fitPng(img);
      return png ? { ok: true, ...png } : { ok: false, reason: 'error', message: 'The screenshot is too large to keep.' };
    },
  });
}

interface HiddenPage<S> extends HiddenRender {
  /** Longest the page may take to load, settle and be rendered. */
  timeoutMs: number;
  /**
   * After load and SETTLE_MS: the result (undefined when the render already ended; check `alive()` after
   * every await). An error thrown here ends the render with a generic message.
   */
  settled(win: BrowserWindow, wc: WebContents, alive: () => boolean): Promise<S | HiddenFailure | undefined>;
}

/**
 * The life of one hidden, offscreen page window (captures and exports): created with the hardened
 * preferences at `width` x `height` CSS pixels, guarded before it loads, destroyed when the result is
 * in, on a load failure, a crash, a hang, an abort or after `timeoutMs`.
 */
function openHiddenPage<S extends { ok: true }>(req: { url: string; width: number; height: number }, signal: AbortSignal | undefined, how: HiddenPage<S>): Promise<S | HiddenFailure> {
  return new Promise<S | HiddenFailure>((resolve) => {
    const win = new BrowserWindow({
      width: req.width,
      height: req.height,
      useContentSize: true,
      show: false,
      skipTaskbar: true,
      focusable: false,
      paintWhenInitiallyHidden: true,
      enableLargerThanScreen: true,
      webPreferences: { ...HIDDEN_PAGE_PREFERENCES, ...(how.session ? { session: how.session } : {}) },
    });
    // Windows shrinks a new window to fit the display (`enableLargerThanScreen` is macOS only), so on a
    // small screen the page would render narrower than asked; a resize after creation is not clamped.
    const [contentWidth, contentHeight] = win.getContentSize();
    if (contentWidth !== req.width || contentHeight !== req.height) win.setContentSize(req.width, req.height);
    captureWindows.add(win);
    const wc = win.webContents;
    let done = false;
    const finish = (r: S | HiddenFailure) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      captureWindows.delete(win);
      if (!win.isDestroyed()) win.destroy();
      resolve(r);
    };
    const onAbort = () => finish({ ok: false, reason: 'error', message: 'The capture was cancelled.' });
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout', message: `The page did not load and settle within ${how.timeoutMs / 1000} seconds.` }), how.timeoutMs);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });

    how.guard(wc, finish);
    wc.setAudioMuted(true);
    wc.on('render-process-gone', () => finish({ ok: false, reason: 'error', message: 'The page crashed while it was being captured.' }));
    wc.on('unresponsive', () => finish({ ok: false, reason: 'timeout', message: 'The page stopped responding.' }));
    wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: aborted (by a later load, or a navigation cut off above)
      finish({ ok: false, reason: 'error', message: how.loadFailed(code) });
    });
    wc.once('did-finish-load', () => {
      setTimeout(() => void shoot(), SETTLE_MS);
    });
    const alive = () => !done && !win.isDestroyed();
    const shoot = async () => {
      try {
        if (!alive()) return;
        const r = await how.settled(win, wc, alive);
        if (r) finish(r);
      } catch {
        finish({ ok: false, reason: 'error', message: 'The page could not be captured.' });
      }
    };
    win.loadURL(req.url).catch(() => undefined); // failures arrive as did-fail-load (or the timeout)
  });
}

/**
 * A full-page render: the page's own height (a number, clamped: a hostile page could say anything),
 * at least `height` and at most `max`; the window grows to it and the page gets time to lay out.
 * Returns the height the window has now.
 */
async function growToPage(win: BrowserWindow, wc: WebContents, width: number, height: number, max: number, alive: () => boolean): Promise<number> {
  const raw: unknown = await wc.executeJavaScript('Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0)', false);
  const h = Math.min(max, Math.max(height, Math.round(typeof raw === 'number' && Number.isFinite(raw) ? raw : height)));
  if (!alive() || h <= height) return height;
  win.setContentSize(width, h);
  await new Promise((r) => setTimeout(r, RESIZE_SETTLE_MS));
  return h;
}

/**
 * The capture window's own navigation rules, on top of hardening.ts: no window.open, and any
 * navigation or redirect of the top page to another origin ends the capture (`offOrigin`).
 */
export function guardCaptureContents(wc: WebContents, first: URL, offOrigin: () => void): void {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => {
    if (sameCaptureOrigin(first, url)) return;
    event.preventDefault();
    offOrigin();
  });
  wc.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (sameCaptureOrigin(first, url)) return;
    event.preventDefault();
    if (isMainFrame !== false) offOrigin();
  });
  // Anything that starts another top-level document elsewhere (a backstop for both events above).
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument && !sameCaptureOrigin(first, details.url)) offOrigin();
  });
  // Frames stay on the first origin too (the session also cancels their requests).
  wc.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame && !sameCaptureOrigin(first, details.url)) details.preventDefault();
  });
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

/**
 * The image as a PNG within EVIDENCE_LIMITS.maxWidth x maxHeight and the per-image attachment limit
 * (so the reviewer can be shown it): scaled down when it is bigger. Undefined when it cannot fit.
 */
function fitPng(img: Electron.NativeImage): { png: Buffer; width: number; height: number } | undefined {
  let { width, height } = img.getSize();
  const scale = Math.min(1, EVIDENCE_LIMITS.maxWidth / width, EVIDENCE_LIMITS.maxHeight / height);
  let cur = scale < 1 ? img.resize({ width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)), quality: 'good' }) : img;
  for (let i = 0; i < 4; i++) {
    const png = cur.toPNG();
    ({ width, height } = cur.getSize());
    if (png.length <= ATTACHMENT_LIMITS.imageBytes) return { png, width, height };
    const f = Math.sqrt(ATTACHMENT_LIMITS.imageBytes / png.length) * 0.9;
    cur = cur.resize({ width: Math.max(1, Math.floor(width * f)), height: Math.max(1, Math.floor(height * f)), quality: 'good' });
  }
  return undefined;
}

/** The last app window closed: drop hidden capture windows so `window-all-closed` (quit) fires. */
export function closeCaptureWindows(): void {
  for (const w of [...captureWindows]) if (!w.isDestroyed()) w.destroy();
  captureWindows.clear();
}
