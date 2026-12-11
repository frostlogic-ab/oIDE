import { ARTIFACT_EXPORT_LIMITS } from '@oide/protocol';
import type { Logger } from '../main/ipc/router.js';
import type { ExportRenderFn, ExportRenderOutcome, ExportRenderRequest } from '../main/services/artifact-export.js';
import { artifactIdOfUrl } from '../main/services/artifact-preview.js';
import { ARTIFACT_SCHEME } from '../main/services/core.js';
import { launchChromium, type CdpEvent, type RunningChromium } from './chromium.js';

/**
 * A design's Export › PNG / PDF in web mode (ADR 0025 amendment 2026-12-08): the server's
 * `Platform.exportArtifactPage`, rendering in a fresh headless Chromium (chromium.ts) what the desktop
 * renders in its hidden window (page-capture-window.ts `exportArtifactPage`), with the same rules:
 *
 * - Only `oide-artifact://<id>/<page>` URLs, built by main from the artifact (artifact-export.ts).
 * - The page opens on a private origin, `https://design.oide.invalid`, that never reaches the network:
 *   every request to it is answered in-process with what `oide-artifact://<id>/…` answers
 *   (resolveArtifactRequest: the current version's files, oIDE's runtime and page scripts), served with
 *   the artifact's own CSP (`cspFor`: no network but the hosts the user allowed, `sandbox allow-scripts`,
 *   so the page is an opaque origin with no storage, dialogs, popups or top navigation by frames).
 *   Root-relative URLs resolve inside the design, as on the desktop.
 * - Any other request is failed unless it is a subresource from `https://<host>` on the default port
 *   for a host the user allowed this artifact (ADR 0032); a document elsewhere never loads. The proxy
 *   in chromium.ts is the backstop for what the protocol does not see (WebSocket, WebRTC).
 * - Load, then SETTLE_MS for fonts and images; a full-page render grows to the page's height (clamped);
 *   PNG at the CSS size (twice the pixels at `scale` 2), or a one-page PDF of that size.
 *   START_TIMEOUT_MS for Chromium to start, then EXPORT_TIMEOUT_MS for the rest; one render at a time.
 */

/** The origin a design page is rendered on: never resolved or connected to (`.invalid`, RFC 6761). */
export const DESIGN_ORIGIN = 'https://design.oide.invalid';

/** After load: time for a React design to render and for fonts and images to paint (as the desktop). */
const SETTLE_MS = 1000;
/** After growing the page for a full-page render. */
const RESIZE_SETTLE_MS = 300;
/**
 * Longest Chromium may take to start (to answer its first command). Its own limit, as it says nothing
 * about the design: the first start on a machine reads Chromium (some 300 MB) from a cold disk. On CI the
 * first export took 12-28 s, the next ones 2-3 s.
 */
const START_TIMEOUT_MS = 60_000;
/** Longest an export may take, once Chromium runs, to load, settle and render (as the desktop). */
const EXPORT_TIMEOUT_MS = 30_000;
/** CSS pixels per inch: the PDF page is the rendered page's size. */
const CSS_PX_PER_INCH = 96;

export type ResolvedFile = { body: string | Buffer; mime: string };

export interface DesignRendererOptions {
  chromiumPath: string;
  /** `--no-sandbox` (containers without user namespaces; OIDE_WEB_CHROMIUM_SANDBOX=off). */
  noSandbox: boolean;
  /** What `oide-artifact://<id>/<path>` answers (resolveArtifactRequest), or null (404). */
  resolve(url: string): Promise<ResolvedFile | null>;
  /** The artifact's CSP (`ArtifactNetwork.cspFor`). */
  csp(id: string): string;
  /** The web hosts the artifact may load from (`ArtifactNetwork.hostsFor`). */
  hosts(id: string): string[];
  log: Logger;
  /** Tests: another launcher. */
  launch?: typeof launchChromium;
}

export type RouteDecision = { kind: 'artifact'; url: string } | { kind: 'continue' } | { kind: 'block' };

/**
 * What happens to one request of the page: the design's own origin is answered from the artifact (GET
 * and HEAD only); an allowed host's subresource goes out (https, default port, exact host); the rest fails.
 */
export function routeRequest(id: string, hosts: readonly string[], url: string, method: string, resourceType: string): RouteDecision {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'block' };
  }
  if (u.origin === DESIGN_ORIGIN) {
    if (method !== 'GET' && method !== 'HEAD') return { kind: 'block' };
    return { kind: 'artifact', url: `${ARTIFACT_SCHEME}://${encodeURIComponent(id)}${u.pathname}` };
  }
  if (resourceType === 'Document') return { kind: 'block' };
  if (u.protocol === 'https:' && u.port === '' && !u.username && !u.password && hosts.includes(u.hostname)) return { kind: 'continue' };
  return { kind: 'block' };
}

/** `oide-artifact://<id>/<path>` → the same path on DESIGN_ORIGIN, or undefined for any other URL. */
export function designPageUrl(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:` || !artifactIdOfUrl(url)) return undefined;
  return `${DESIGN_ORIGIN}${u.pathname || '/'}`;
}

export function createDesignRenderer(o: DesignRendererOptions): ExportRenderFn {
  let chain: Promise<unknown> = Promise.resolve();
  return (req, signal) => {
    const run = () => renderOnce(o, req, signal);
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  };
}

type Failure = Extract<ExportRenderOutcome, { ok: false }>;
const fail = (reason: Failure['reason'], message: string): Failure => ({ ok: false, reason, message });

async function renderOnce(o: DesignRendererOptions, req: ExportRenderRequest, signal: AbortSignal | undefined): Promise<ExportRenderOutcome> {
  const id = artifactIdOfUrl(req.url);
  const pageUrl = designPageUrl(req.url);
  if (!id || !pageUrl) return fail('refused', 'Not a page of an artifact.');
  if (signal?.aborted) return fail('error', 'The export was cancelled.');
  // The page must be a file of the design's current version: say so before starting a browser.
  if (!(await o.resolve(req.url).catch(() => null))) return fail('error', 'This page is not a file of the design (its current version).');

  const hosts = o.hosts(id);
  const csp = o.csp(id);
  // Chromium's stderr: logged at debug, and watched for the one reason an operator must act on.
  let tail = '';
  let sandboxUnusable = false;
  const onStderr = (c: string) => {
    o.log.debug('[chromium]', c.trimEnd());
    tail = (tail + c).slice(-STDERR_TAIL);
    if (!sandboxUnusable && chromiumSandboxUnusable(tail)) sandboxUnusable = true;
  };
  let browser: RunningChromium;
  try {
    browser = await (o.launch ?? launchChromium)({ path: o.chromiumPath, hosts, noSandbox: o.noSandbox, onStderr });
  } catch (err) {
    o.log.warn('[web] Chromium did not start', err);
    return fail('error', 'The server could not start Chromium to render the design.');
  }

  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  let over = false;
  let started: () => void = () => {};
  const cutOff = new Promise<Failure>((resolve) => {
    const limit = (ms: number, what: string) => {
      clearTimeout(timer);
      // Closing a Chromium that never answered fails its first command: no new timer then.
      if (over) return;
      timer = setTimeout(() => resolve(fail('timeout', `${what} within ${ms / 1000} seconds.`)), ms);
    };
    limit(START_TIMEOUT_MS, "The server's Chromium did not start");
    started = () => limit(EXPORT_TIMEOUT_MS, 'The design did not load and render');
    onAbort = () => resolve(fail('error', 'The export was cancelled.'));
    signal?.addEventListener('abort', onAbort, { once: true });
    void browser.exited.then(() => resolve(fail('error', 'Chromium stopped while it rendered the design.')));
  });
  let outcome: ExportRenderOutcome;
  try {
    outcome = await Promise.race([drive(o, browser, req, { id, pageUrl, hosts, csp }, started), cutOff]);
  } catch (err) {
    if (!sandboxUnusable) o.log.warn('[web] rendering a design failed', err);
    outcome = fail('error', 'The design could not be rendered.');
  } finally {
    over = true;
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    await browser.dispose();
  }
  // Checked after dispose: by then Chromium has exited and what it wrote to stderr has been read.
  if (!outcome.ok && sandboxUnusable) {
    o.log.warn('[web] Chromium has no usable sandbox on this server; set OIDE_WEB_CHROMIUM_SANDBOX=off (see docs/wiki/pages/web-mode.md, Design export)');
    return fail('error', SANDBOX_UNUSABLE_MESSAGE);
  }
  return outcome;
}

/** Chromium's stderr kept to spot the sandbox line (a chunk may split it). */
const STDERR_TAIL = 4096;

/**
 * Chromium exits at start when it cannot sandbox itself: unprivileged user namespaces are off (Ubuntu
 * 23.10+ restricts them with AppArmor; Docker's default seccomp profile refuses them), or it runs as root.
 */
export function chromiumSandboxUnusable(stderr: string): boolean {
  return /No usable sandbox!|Running as root without --no-sandbox is not supported/.test(stderr);
}

export const SANDBOX_UNUSABLE_MESSAGE =
  "The server's Chromium could not start its sandbox (unprivileged user namespaces are off: Ubuntu 23.10+ restricts them with AppArmor; or it runs as root). " +
  'Set OIDE_WEB_CHROMIUM_SANDBOX=off on the server, or allow user namespaces for Chromium.';

async function drive(o: DesignRendererOptions, browser: RunningChromium, req: ExportRenderRequest, page: { id: string; pageUrl: string; hosts: string[]; csp: string }, started: () => void): Promise<ExportRenderOutcome> {
  const { cdp } = browser;
  let sessionId = '';
  let crashed: (f: Failure) => void = () => {};
  const crash = new Promise<Failure>((resolve) => (crashed = resolve));
  let onLoad: () => void = () => {};
  const loaded = new Promise<void>((resolve) => (onLoad = resolve));
  const send = <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) => cdp.send<T>(method, params, sessionId);

  const answer = async (e: CdpEvent) => {
    const requestId = e.params.requestId as string;
    const request = (e.params.request ?? {}) as { url?: string; method?: string };
    const route = routeRequest(page.id, page.hosts, request.url ?? '', request.method ?? 'GET', String(e.params.resourceType ?? ''));
    try {
      if (route.kind === 'continue') return await send('Fetch.continueRequest', { requestId });
      if (route.kind === 'block') return await send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      const hit = await o.resolve(route.url).catch(() => null);
      if (!hit) return await send('Fetch.fulfillRequest', { requestId, responseCode: 404, responseHeaders: [{ name: 'content-type', value: 'text/plain; charset=utf-8' }], body: Buffer.from('Not found').toString('base64') });
      await send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'content-type', value: hit.mime },
          { name: 'content-security-policy', value: page.csp },
          { name: 'x-content-type-options', value: 'nosniff' },
          { name: 'cache-control', value: 'no-store' },
        ],
        body: (typeof hit.body === 'string' ? Buffer.from(hit.body, 'utf8') : hit.body).toString('base64'),
      });
    } catch {
      /* the page or the browser went away; the render ends on its own */
    }
  };

  cdp.onEvent = (e) => {
    if (e.method === 'Fetch.requestPaused' && e.sessionId === sessionId) void answer(e);
    else if (e.method === 'Page.loadEventFired' && e.sessionId === sessionId) onLoad();
    else if (e.method === 'Inspector.targetCrashed' && e.sessionId === sessionId) crashed(fail('error', 'The page crashed while it was being rendered.'));
    else if (e.method === 'Page.javascriptDialogOpening' && e.sessionId === sessionId) void send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
  };

  // The first command: Chromium answers it once it has started.
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
  started();
  const { targetId } = await cdp.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
  ({ sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true }));
  await Promise.all([
    send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }),
    send('Page.enable'),
    send('Inspector.enable').catch(() => undefined),
    send('Emulation.setDeviceMetricsOverride', { width: req.width, height: req.height, deviceScaleFactor: 1, mobile: false }),
  ]);

  const work = async (): Promise<ExportRenderOutcome> => {
    const nav = await send<{ errorText?: string }>('Page.navigate', { url: page.pageUrl });
    if (nav.errorText) return fail('error', `The page did not load (${nav.errorText}).`);
    await loaded;
    await sleep(SETTLE_MS);
    const height = req.fullPage ? await growToPage(send, req.width, req.height) : req.height;
    if (req.as === 'pdf') {
      const { data } = await send<{ data: string }>('Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: false,
        paperWidth: req.width / CSS_PX_PER_INCH,
        paperHeight: height / CSS_PX_PER_INCH,
        marginTop: 0,
        marginBottom: 0,
        marginLeft: 0,
        marginRight: 0,
      });
      const pdf = Buffer.from(data ?? '', 'base64');
      return pdf.length ? { ok: true, data: pdf } : fail('error', 'The page printed nothing.');
    }
    const { data } = await send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: req.width, height, scale: req.scale }, captureBeyondViewport: true });
    const png = Buffer.from(data ?? '', 'base64');
    return png.length ? { ok: true, data: png } : fail('error', 'The page rendered nothing.');
  };
  return Promise.race([work(), crash]);
}

/**
 * A full-page render: the page's own height (a number, clamped: a hostile page could say anything), at
 * least `height` and at most ARTIFACT_EXPORT_LIMITS.fullPageHeight; the viewport grows to it.
 */
async function growToPage(send: <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>, width: number, height: number): Promise<number> {
  const { result } = await send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
    expression: 'Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0)',
    returnByValue: true,
  });
  const raw = result?.value;
  const h = Math.min(ARTIFACT_EXPORT_LIMITS.fullPageHeight, Math.max(height, Math.round(typeof raw === 'number' && Number.isFinite(raw) ? raw : height)));
  if (h <= height) return height;
  await send('Emulation.setDeviceMetricsOverride', { width, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(RESIZE_SETTLE_MS);
  return h;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
