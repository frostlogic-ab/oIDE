import { ATTACHMENT_LIMITS, EVIDENCE_LIMITS, publicPageUrl, WEB_CAPTURE_LIMITS } from '@oide/protocol';
import type { Logger } from '../main/ipc/router.js';
import { ResearchProxy, type ResearchProxyOptions } from '../main/security/research-proxy.js';
import { pngSize, type CaptureOutcome, type CapturePageFn, type CaptureRequest, type RawWebPage } from '../main/services/page-capture.js';
import { CAPTURE_SANDBOX_CSP, PAGE_READ_SCRIPT, RESEARCH_OFF_LIMITS, researchLoadFailed, researchRequestAllowed } from '../main/services/research-page.js';
import { launchChromium, type CdpEvent, type RunningChromium } from './chromium.js';
import type { WebConfig } from './config.js';
import { chromiumSandboxUnusable } from './design-render.js';

/**
 * `web_capture` in web mode (ADR 0062 and ADR 0025, amendments 2026-12-31): the server's
 * `Platform.capturePublicPage`. It opens a public https page for a research agent in a fresh headless Chromium
 * (chromium.ts), with the input, limits, result and rules of the desktop's hidden window (page-capture-window.ts
 * `capturePublicPage`). The page is a stranger's code from the open web: it is treated as hostile.
 *
 * - **Chromium's own sandbox must be on** (`webPageCapturer`): without it a page that broke out of the renderer would run
 *   as oIDE's own user. `--no-sandbox` is never passed here; a Chromium that cannot sandbox itself exits at start.
 * - A new browser and temporary profile per capture, gone afterwards: nothing is left of a page, and no cookie,
 *   sign-in or service worker is shared with another capture.
 * - Every connection, loopback included, goes to the research proxy (`ResearchProxy`: only `CONNECT <host>:443` to a public
 *   address it resolved itself), WebRTC too, and Chromium resolves no name itself. The proxy answers only from the navigation
 *   until the end of the capture, so what Chromium asks for by itself at start goes nowhere.
 * - Every request of the page, its frames and workers is paused at browser level (`Fetch`) and checked
 *   (`researchRequestAllowed`); a service worker's script never loads; every document gets `CAPTURE_SANDBOX_CSP` (no
 *   popups, dialogs, downloads). The top page goes to public https pages only (`publicPageUrl`), else the capture ends.
 *   What `Fetch` does not see (WebSocket, WebRTC, WebTransport) meets the proxy.
 * - Downloads and permission prompts are denied, a site's password prompt is cancelled, another tab is closed.
 * - START_TIMEOUT_MS for Chromium to start, then WEB_CAPTURE_LIMITS.timeoutMs; one capture at a time.
 */

/** After load: time for a page drawn by script, fonts and images (as the desktop). */
const SETTLE_MS = 1000;
/** After growing the page for a full-page capture. */
const RESIZE_SETTLE_MS = 300;
/** Longest Chromium may take to start: the first start on a machine reads it from a cold disk (design-render.ts). */
const START_TIMEOUT_MS = 60_000;
/** Chromium's stderr kept to spot the sandbox line. Never logged here: it could name a page. */
const STDERR_TAIL = 4096;
/** Chromium's net error codes that `researchLoadFailed` has a sentence for (the protocol gives names, Electron codes). */
const NET_ERRORS: Record<string, number> = {
  ERR_NAME_NOT_RESOLVED: -105,
  ERR_TUNNEL_CONNECTION_FAILED: -111,
  ERR_PROXY_CONNECTION_FAILED: -130,
};

const SANDBOX_UNUSABLE =
  "The server's Chromium could not start its sandbox, and oIDE opens web pages only in a sandboxed one. Read the page with WebFetch instead, and tell the person: the guide Run on a server says how to turn the sandbox on.";

export interface WebPageCapturerOptions {
  chromiumPath: string;
  log: Logger;
  /** Tests: the research proxy's lookup and connect. */
  proxy?: Pick<ResearchProxyOptions, 'lookup' | 'connect'>;
  /** Tests: another launcher, and a shorter time for the page. */
  launch?: typeof launchChromium;
  timeoutMs?: number;
}

export interface WebPageCapturer {
  capture: CapturePageFn;
  /** Quit: cancel the running capture, wait for its browser to go, stop the proxy. */
  close(): Promise<void>;
}

/** What this server can open web pages with: a Chromium that runs in its own sandbox, else undefined (`web_capture` is not offered). */
export function webPageCapturer(config: Pick<WebConfig, 'chromiumPath' | 'chromiumNoSandbox'>, log: Logger): WebPageCapturer | undefined {
  return config.chromiumPath && !config.chromiumNoSandbox ? createWebPageCapturer({ chromiumPath: config.chromiumPath, log }) : undefined;
}

export function createWebPageCapturer(o: WebPageCapturerOptions): WebPageCapturer {
  let open = false;
  const proxy = new ResearchProxy({ ...o.proxy, active: () => open });
  const gate: ProxyGate = {
    port: () => proxy.start(),
    open: () => void (open = true),
    shut: () => {
      open = false;
      proxy.closeTunnels();
    },
  };
  const closing = new AbortController();
  let chain: Promise<unknown> = Promise.resolve();
  return {
    capture: (req, signal) => {
      const cancel = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal;
      const run = () => captureOnce(o, gate, req, cancel);
      const next = chain.then(run, run);
      chain = next.catch(() => undefined);
      return next;
    },
    close: async () => {
      closing.abort();
      await chain;
      await proxy.close();
    },
  };
}

interface ProxyGate {
  port(): Promise<number>;
  /** Connections go through from here… */
  open(): void;
  /** …to here; open tunnels are dropped. */
  shut(): void;
}

type Failure = Extract<CaptureOutcome, { ok: false }>;
const fail = (reason: Failure['reason'], message: string): Failure => ({ ok: false, reason, message });
const CANCELLED = fail('error', 'The capture was cancelled.');

async function captureOnce(o: WebPageCapturerOptions, gate: ProxyGate, req: CaptureRequest, signal: AbortSignal): Promise<CaptureOutcome> {
  const checked = publicPageUrl(req.url);
  if (!checked.ok) return fail('refused', checked.reason);
  if (signal.aborted) return CANCELLED;
  let tail = '';
  let browser: RunningChromium;
  try {
    const proxyPort = await gate.port();
    browser = await (o.launch ?? launchChromium)({ path: o.chromiumPath, hosts: [], noSandbox: false, proxyPort, onStderr: (c) => void (tail = (tail + c).slice(-STDERR_TAIL)) });
  } catch (err) {
    o.log.warn('[web] Chromium did not start for a web capture', err);
    return fail('error', 'The server could not start Chromium to open the page.');
  }

  let timer: NodeJS.Timeout | undefined;
  let onAbort: () => void = () => {};
  let over = false;
  let end: (f: Failure) => void = () => {};
  const cutOff = new Promise<Failure>((resolve) => (end = resolve));
  const limit = (ms: number, message: string) => {
    clearTimeout(timer);
    if (!over) timer = setTimeout(() => end(fail('timeout', message)), ms);
  };
  const timeoutMs = o.timeoutMs ?? WEB_CAPTURE_LIMITS.timeoutMs;
  let outcome: CaptureOutcome;
  try {
    limit(START_TIMEOUT_MS, `The server's Chromium did not start within ${START_TIMEOUT_MS / 1000} seconds.`);
    onAbort = () => end(CANCELLED);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void browser.exited.then(() => end(fail('error', 'Chromium stopped while it opened the page.')));
    const started = () => limit(timeoutMs, `The page did not load and settle within ${timeoutMs / 1000} seconds.`);
    outcome = await Promise.race([cutOff, drive(browser, { ...req, url: checked.url.href }, gate, started, end)]);
  } catch (err) {
    o.log.warn('[web] a web capture failed', err);
    outcome = fail('error', 'The page could not be captured.');
  } finally {
    over = true;
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    gate.shut();
    await browser.dispose();
  }
  // After dispose: by then Chromium has exited and its stderr has been read.
  if (!outcome.ok && chromiumSandboxUnusable(tail)) {
    o.log.warn('[web] Chromium has no usable sandbox on this server, so research agents cannot open web pages (docs/wiki/pages/web-mode.md, Web pages for a research)');
    return fail('error', SANDBOX_UNUSABLE);
  }
  return outcome;
}

type Send = <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>;

/** Open the page and read it. `end` ends the capture from an event (the page left the public web, it crashed). */
async function drive(browser: RunningChromium, req: CaptureRequest, gate: ProxyGate, started: () => void, end: (f: Failure) => void): Promise<CaptureOutcome> {
  const { cdp } = browser;
  let sessionId = '';
  let targetId = '';
  let navigating = false;
  /** A document of the web is in: the load event of `about:blank` does not count. */
  let committed = false;
  let onLoad: () => void = () => {};
  const loaded = new Promise<void>((resolve) => (onLoad = resolve));
  const send: Send = (method, params = {}) => cdp.send(method, params, sessionId);
  const quietly = (p: Promise<unknown>) => void p.catch(() => undefined); // the page or the browser went away: the capture ends on its own
  const offLimits = () => end(fail('refused', RESEARCH_OFF_LIMITS));

  const onRequest = (p: Record<string, unknown>) => {
    const { requestId, responseStatusCode: status } = p as { requestId: string; responseStatusCode?: number };
    const request = (p.request ?? {}) as { url?: string; headers?: Record<string, string> };
    const url = request.url ?? '';
    const document = p.resourceType === 'Document';
    // The response of a document (the only ones paused): the sandbox CSP on top of its own headers.
    if (status !== undefined || p.responseErrorReason !== undefined) {
      if (status === undefined || (status >= 300 && status < 400)) return quietly(cdp.send('Fetch.continueRequest', { requestId }));
      const headers = Array.isArray(p.responseHeaders) ? (p.responseHeaders as unknown[]) : [];
      return quietly(cdp.send('Fetch.continueResponse', { requestId, responseCode: status, responseHeaders: [...headers, { name: 'content-security-policy', value: CAPTURE_SANDBOX_CSP }] }));
    }
    const type = !document ? 'other' : p.frameId === targetId ? 'mainFrame' : 'subFrame';
    const serviceWorker = Object.entries(request.headers ?? {}).some(([k, v]) => k.toLowerCase() === 'service-worker' && String(v).toLowerCase() === 'script');
    if (researchRequestAllowed(url, type) && !serviceWorker) return quietly(cdp.send('Fetch.continueRequest', { requestId }));
    if (type === 'mainFrame') offLimits();
    quietly(cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }));
  };

  cdp.onEvent = (e: CdpEvent) => {
    const p = e.params;
    if (e.method === 'Fetch.requestPaused') onRequest(p);
    else if (e.method === 'Fetch.authRequired') quietly(cdp.send('Fetch.continueWithAuth', { requestId: p.requestId, authChallengeResponse: { response: 'CancelAuth' } }));
    else if (e.method === 'Target.targetCreated') {
      const t = (p.targetInfo ?? {}) as { type?: string; targetId?: string };
      // window.open is blocked by the sandbox CSP and Chromium's popup blocker; a tab that opens anyway is closed.
      if (navigating && t.type === 'page' && t.targetId !== targetId) quietly(cdp.send('Target.closeTarget', { targetId: t.targetId }));
    } else if (e.sessionId !== sessionId) return;
    else if (e.method === 'Page.frameStartedNavigating') {
      // What never becomes a request (data:, blob:, about:) is caught here, and below when it is in.
      if (navigating && p.frameId === targetId && !/samedocument/i.test(String(p.navigationType)) && !publicPageUrl(String(p.url)).ok) offLimits();
    } else if (e.method === 'Page.frameNavigated') {
      const f = (p.frame ?? {}) as { parentId?: string; url?: string; unreachableUrl?: string };
      if (!navigating || f.parentId) return;
      if (f.unreachableUrl) {
        // The first page's error is Page.navigate's own answer; this is a page it went on to.
        if (committed) end(fail('error', 'The page went on to another page that did not load.'));
      } else if (!publicPageUrl(f.url ?? '').ok) offLimits();
      else committed = true;
    } else if (e.method === 'Page.loadEventFired') {
      if (committed) onLoad();
    } else if (e.method === 'Page.javascriptDialogOpening') quietly(send('Page.handleJavaScriptDialog', { accept: false }));
    else if (e.method === 'Inspector.targetCrashed') end(fail('error', 'The page crashed while it was being captured.'));
  };

  // The first command: Chromium answers it once it has started. Any of these that fails ends the capture.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  started();
  await cdp.send('Fetch.enable', {
    handleAuthRequests: true,
    patterns: [
      { urlPattern: '*', requestStage: 'Request' },
      { urlPattern: '*', resourceType: 'Document', requestStage: 'Response' },
    ],
  });
  ({ targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' }));
  ({ sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }));
  await Promise.all([
    cdp.send('Target.setDiscoverTargets', { discover: true }),
    send('Page.enable'),
    send('Inspector.enable'),
    send('Emulation.setDeviceMetricsOverride', { width: req.width, height: req.height, deviceScaleFactor: 1, mobile: false }),
  ]);

  navigating = true;
  gate.open();
  const nav = await send<{ errorText?: string; isDownload?: boolean }>('Page.navigate', { url: req.url });
  if (nav.isDownload) return fail('error', 'This URL is a file to download, not a page.');
  if (nav.errorText) return fail('error', loadFailed(nav.errorText));
  await loaded;
  await sleep(SETTLE_MS);
  const height = req.fullPage ? await growToPage(send, targetId, req) : req.height;
  const shot = await screenshot(send, req.width, height);
  if (!shot.ok) return shot;
  const read = await evaluate(send, targetId, PAGE_READ_SCRIPT).catch(() => undefined);
  const raw = read && typeof read === 'object' ? (read as RawWebPage) : {};
  // The browser's own record of where the page is, not the page's word.
  const { targetInfo } = await cdp.send<{ targetInfo?: { url?: string } }>('Target.getTargetInfo', { targetId });
  return { ...shot, page: { title: raw.title, text: raw.text, links: raw.links, url: targetInfo?.url } };
}

/** `net::ERR_…` as the sentence the desktop gives for its code. */
function loadFailed(errorText: string): string {
  const name = errorText.replace(/^net::/, '');
  const code = NET_ERRORS[name];
  if (code !== undefined) return researchLoadFailed(code);
  if (name.startsWith('ERR_CERT_')) return `The site's certificate is not valid (${name}).`;
  return `The page did not load (${/^[A-Z0-9_]{1,80}$/.test(name) ? name : 'unknown error'}).`;
}

/** Evaluate in a new isolated world: the page's scripts cannot change what the code sees of the language. */
async function evaluate(send: Send, frameId: string, expression: string): Promise<unknown> {
  const { executionContextId: contextId } = await send<{ executionContextId: number }>('Page.createIsolatedWorld', { frameId, worldName: 'oide' });
  const { result } = await send<{ result?: { value?: unknown } }>('Runtime.evaluate', { expression, contextId, returnByValue: true });
  return result?.value;
}

/** A full-page capture: the page's own height (clamped: a hostile page could say anything); the viewport grows to it. */
async function growToPage(send: Send, frameId: string, req: CaptureRequest): Promise<number> {
  const raw = await evaluate(send, frameId, 'Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0)');
  const h = Math.min(EVIDENCE_LIMITS.maxHeight, Math.max(req.height, Math.round(typeof raw === 'number' && Number.isFinite(raw) ? raw : req.height)));
  if (h <= req.height) return req.height;
  await send('Emulation.setDeviceMetricsOverride', { width: req.width, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(RESIZE_SETTLE_MS);
  return h;
}

/** The page as a PNG within the per-image attachment limit, scaled down when it is bigger (as `fitPng` on the desktop). */
async function screenshot(send: Send, width: number, height: number): Promise<{ ok: true; png: Buffer; width: number; height: number } | Failure> {
  let scale = 1;
  for (let i = 0; i < 5; i++) {
    const { data } = await send<{ data?: string }>('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale }, captureBeyondViewport: true });
    const png = Buffer.from(data ?? '', 'base64');
    const size = pngSize(png);
    if (!size) return fail('error', 'The page rendered nothing.');
    if (png.length <= ATTACHMENT_LIMITS.imageBytes) return { ok: true, png, ...size };
    scale *= Math.sqrt(ATTACHMENT_LIMITS.imageBytes / png.length) * 0.9;
  }
  return fail('error', 'The screenshot is too large to keep.');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
