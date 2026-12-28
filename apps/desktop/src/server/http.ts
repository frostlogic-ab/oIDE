import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { IPC_EVENT_CHANNEL, type WebDialogRequest } from '@oide/protocol';
import type { ArtifactStore } from '@oide/store';
import type { BrowserTab } from '../main/context.js';
import { createEmitter, type EventTarget } from '../main/ipc/emit.js';
import type { IpcRouter, Logger } from '../main/ipc/router.js';
import { buildCsp } from '../main/security/csp.js';
import { artifactIdOfUrl, NET_PATH, NET_SOURCE, PICKER_PATH, PICKER_SOURCE, REACT_RUNTIME_PATH, resolveArtifactRequest, type PreviewDrafts } from '../main/services/artifact-preview.js';
import { ARTIFACT_CSP, ARTIFACT_SCHEME } from '../main/services/core.js';
import { EXTENSION_SCHEME, resolveExtensionUrl, type ExtensionUiLookup } from '../main/services/extension-ui.js';
import { WEB_APP_FILES, WEB_APP_HEAD } from './web-app.js';

/**
 * The web gateway (ADR 0025). One HTTP listener serves:
 *
 *   GET  /                          the React app (out/renderer) with a per-run session token
 *   POST /_oide/invoke              one `window.oide.invoke` call → IpcRouter.dispatch (same Zod contract), from the tab in `x-oide-tab`
 *                                   (`vault.*` and what saves a model key or an MCP token: with that tab's proof in `x-oide-vault-proof`)
 *   GET  /_oide/events?token=…&tab=…   Server-Sent Events: every main → renderer event, for the tab with that id
 *   POST /_oide/tab                 the tab in the `x-oide-tab` header got focus or the person's input
 *   GET  /_frame/<key>/artifact/<id>/…   what `oide-artifact://<id>/…` serves in the desktop app
 *   GET  /_frame/<key>/ext/<origin>/…    what `oide-ext://<origin>/…` serves
 *
 * `<key>` is a random per-run frame key (not the session token: frame pages can read their own URL).
 * Relative links inside a frame page keep it; another site cannot guess it, so it cannot embed
 * artifact or extension files. Frame responses carry no CORP header (see frameResponse).
 *   GET  /__oide/net.js, /__oide/picker.js, /__oide/react-runtime.js   the files artifact pages load root-relative
 *
 *   GET  /manifest.webmanifest, /push-worker.js, /icon-….png   the web app manifest and the service worker for notifications (web-app.ts)
 *
 * There is no login here: the docker-compose nginx (HTTP basic auth) or another proxy authenticates.
 * What this layer adds: the session token (only in the app page, so another site cannot call
 * /_oide/*: it cannot read the page), an Origin check on every /_oide request, an optional Host
 * allow-list against DNS rebinding, body size caps, and the same no-network CSPs as the desktop
 * schemes, with `sandbox allow-scripts` on every frame page so it is an opaque origin even when opened
 * as a top-level page.
 */

export interface WebServerOptions {
  router: IpcRouter;
  rendererDir: string;
  runtimeFile: string;
  artifacts: () => ArtifactStore;
  /** The CSP of an artifact's preview pages: no network but the hosts the user allowed (ADR 0032). */
  artifactCsp?: (id: string) => string;
  /** Unsaved edits the open view previews live (served under the draft URL). */
  previewDrafts?: () => PreviewDrafts;
  extensionUi: ExtensionUiLookup;
  /** Dialogs still open, sent to a tab when it connects. */
  openDialogs: () => WebDialogRequest[];
  /** The server's platform (paths and keys follow it). */
  platform: string;
  allowedHosts: string[] | null;
  /** The server renders a design's Export › PNG / PDF (a headless Chromium): the app page says so (`data-export`). */
  designExport?: boolean;
  log: Logger & { info?(...a: unknown[]): void };
  /** Per-run token; random by default. */
  token?: string;
  /** The tab with this id has an event stream now, or its stream ended. A lost network ends it too: the tab may be back. */
  onTab?: (id: string, connected: boolean) => void;
  /** Per-run key in frame URLs; random by default. */
  frameKey?: string;
}

export interface WebServer {
  server: Server;
  /** Event targets for main's emitter (one per connected tab). */
  targets(): EventTarget[];
  /** The connected tab the person used last, or null when none is connected. */
  activeTarget(): EventTarget | null;
  /**
   * That tab, or the one with the id `prefer` while it is connected, to keep sending to it alone until it disconnects
   * (MainContext.activeTab): one object per open stream.
   */
  activeTab(prefer?: string): BrowserTab | null;
  clientCount(): number;
  token: string;
  /** Close every event stream (shutdown). */
  closeClients(): void;
}

/** Largest `/_oide/invoke` body: an image attachment is ≤ 25 MB, as base64 about 34 MB. */
export const MAX_INVOKE_BYTES = 48 * 1024 * 1024;
/** An event stream this far behind (a stalled tab) is dropped; the tab reconnects and reloads. */
const MAX_BUFFERED = 32 * 1024 * 1024;
const HEARTBEAT_MS = 20_000;
/** A tab's id: random, made by the page on each load (renderer lib/web/bridge.ts). Anything else counts as no id. */
const TAB_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** Tab ids whose last use is remembered, so a tab that reconnects keeps its place. */
const MAX_TAB_USES = 500;

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
};

const BASE_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

/** The app page's CSP: the desktop policy, frames from this origin only (the /_frame pages), never framed itself. */
export function appCsp(): string {
  return `${buildCsp({ frameSrc: ["'self'"] })}; frame-ancestors 'none'`;
}

/** Frame pages: the desktop CSP plus `sandbox allow-scripts` (opaque origin) and only the app may frame them. */
export function frameCsp(csp: string): string {
  const sandboxed = /(^|;)\s*sandbox\b/.test(csp) ? csp : `sandbox allow-scripts; ${csp}`;
  return `${sandboxed}; frame-ancestors 'self'`;
}

/** The person typed to the orchestrator or pressed to talk (the wake word starts on its own, so it is no use of the tab). */
function asksOrchestrator(request: unknown): boolean {
  const { command, input } = (request ?? {}) as { command?: unknown; input?: { trigger?: unknown } | null };
  return command === 'orchestrator.send' || (command === 'voice.open' && !!input && input.trigger !== 'wake');
}

/** The commands whose output carries an `oide-artifact://` or `oide-ext://` frame URL. */
const FRAME_URL_COMMANDS = new Set(['artifacts.previewUrl', 'extensions.uiUrl']);

/** A desktop frame URL as this server's path (`oide-artifact://a/b` → `/_frame/<key>/artifact/a/b`); other strings unchanged. */
export function webFrameUrl(url: string, key: string): string {
  if (url.startsWith(`${ARTIFACT_SCHEME}://`)) return `/_frame/${key}/artifact/${url.slice(ARTIFACT_SCHEME.length + 3)}`;
  if (url.startsWith(`${EXTENSION_SCHEME}://`)) return `/_frame/${key}/ext/${url.slice(EXTENSION_SCHEME.length + 3)}`;
  return url;
}

/** The output of `command`, with its frame URL (`{ url }`) rewritten for the browser. */
export function webOutput(command: unknown, value: unknown, key: string): unknown {
  if (typeof command !== 'string' || !FRAME_URL_COMMANDS.has(command)) return value;
  if (!value || typeof value !== 'object' || typeof (value as { url?: unknown }).url !== 'string') return value;
  return { ...value, url: webFrameUrl((value as { url: string }).url, key) };
}

/** Inject the web marker (token, server platform) and the web app's links (web-app.ts), and drop the build's CSP meta tag (the header carries the web CSP). */
export function webIndexHtml(html: string, token: string, platform: string, opts: { designExport?: boolean } = {}): string {
  const esc = (s: string) => s.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`);
  const marker = `<meta name="oide-web" content="${esc(token)}" data-platform="${esc(platform)}"${opts.designExport ? ' data-export="1"' : ''} />\n    ${WEB_APP_HEAD}`;
  const withoutCsp = html.replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>\s*/i, '');
  return withoutCsp.includes('<head>') ? withoutCsp.replace('<head>', `<head>\n    ${marker}`) : `${marker}\n${withoutCsp}`;
}

function send(res: ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(body);
}

function json(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, JSON.stringify(value), { 'content-type': 'application/json; charset=utf-8' });
}

function readBody(req: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(Object.assign(new Error('Request too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sameToken(a: unknown, token: string): boolean {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(token);
  return x.length === y.length && timingSafeEqual(x, y);
}

function tabId(v: unknown): string | undefined {
  return typeof v === 'string' && TAB_ID.test(v) ? v : undefined;
}

/**
 * The host the browser addressed: the `Host` header only. `X-Forwarded-Host` is never trusted: a page
 * that reached this server through DNS rebinding is same-origin and may set that header itself.
 * Proxies must pass `Host` through (docker/nginx does).
 */
function requestHost(req: IncomingMessage): string {
  return (req.headers.host ?? '').toLowerCase();
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * What the page sends and gets cannot be read on the way: it is open on localhost (an SSH tunnel included), or the proxy in
 * front says HTTPS (`X-Forwarded-Proto`; with several values, all must). Without that header the answer is no.
 * This protects the person's own page. It proves nothing about the sender: a program on the server can send any header.
 */
export function isSecure(req: IncomingMessage): boolean {
  if (LOCAL_HOSTS.has(requestHost(req).replace(/:\d+$/, ''))) return true;
  const proto = req.headers['x-forwarded-proto'];
  return !!proto && String(proto).split(',').every((p) => p.trim().toLowerCase() === 'https');
}

/** A request the app page itself made: its Origin (when sent) is this host, and fetch metadata does not say cross-site. */
export function isSameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const host = requestHost(req);
    const o = new URL(origin);
    // A Host with a port must match exactly; a Host without one (a proxy that drops the public port)
    // must match the host name.
    const hostHasPort = /:\d+$/.test(host);
    return hostHasPort ? o.host.toLowerCase() === host : o.hostname.toLowerCase() === host;
  } catch {
    return false;
  }
}

/** A file of `dir` for a URL path, or null (`..`, backslashes, NUL, dot files, outside the folder). */
function staticFile(dir: string, urlPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (!rel || rel.includes('\0') || rel.includes('\\') || rel.split('/').some((s) => s === '..' || s.startsWith('.'))) return null;
  const file = resolve(dir, rel);
  const back = relative(resolve(dir), file);
  if (!back || back.startsWith('..') || isAbsolute(back)) return null;
  return file;
}

export function createWebServer(o: WebServerOptions): WebServer {
  const token = o.token ?? randomBytes(32).toString('hex');
  const instance = randomBytes(8).toString('hex');
  const frameKey = o.frameKey ?? randomBytes(16).toString('hex');
  const framePrefix = `/_frame/${frameKey}/`;
  /** Every open event stream, oldest first, with its tab's id (undefined: the page sent none, or a malformed one). */
  const clients = new Map<ServerResponse, string | undefined>();
  /** Tab id → when it was last used (a counter), least recently used first. Kept while a tab is away. */
  const tabUses = new Map<string, number>();
  let useCount = 0;
  /** What `activeTab` gave out per open stream, and who is told when it closes. */
  const tabs = new Map<ServerResponse, { tab: BrowserTab; told: Set<() => void> }>();
  let indexHtml: Promise<string> | null = null;
  const loadIndex = () => (indexHtml ??= readFile(resolve(o.rendererDir, 'index.html'), 'utf8').then((h) => webIndexHtml(h, token, o.platform, { designExport: !!o.designExport })));

  const writeEvent = (res: ServerResponse, message: unknown, event?: string) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.writableLength > MAX_BUFFERED) {
      o.log.warn('[web] dropping a stalled event stream');
      res.destroy();
      return;
    }
    res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(message)}\n\n`);
  };

  const target = (res: ServerResponse): EventTarget => ({
    isDestroyed: () => res.destroyed || res.writableEnded,
    send: (channel, message) => {
      if (channel !== IPC_EVENT_CHANNEL) return;
      writeEvent(res, message);
    },
  });

  const tabUsed = (id: string) => {
    tabUses.delete(id);
    tabUses.set(id, ++useCount);
    if (tabUses.size > MAX_TAB_USES) tabUses.delete(tabUses.keys().next().value!);
  };

  /** The open stream of the tab used last. Tabs never used come after the others; a tie goes to the newest stream. */
  const activeClient = (): ServerResponse | null => {
    let best: ServerResponse | null = null;
    let bestUse = -1;
    for (const [res, id] of clients) {
      if (res.destroyed || res.writableEnded) continue;
      const use = (id && tabUses.get(id)) || 0;
      if (use < bestUse) continue;
      best = res;
      bestUse = use;
    }
    return best;
  };

  /** A stream is over: it is no window any more, and whoever kept its tab is told. */
  const leave = (res: ServerResponse) => {
    const id = clients.get(res);
    if (!clients.delete(res)) return;
    const told = tabs.get(res)?.told;
    tabs.delete(res);
    if (id) o.onTab?.(id, false);
    for (const fn of told ?? []) fn();
  };

  const activeTab = (prefer?: string): BrowserTab | null => {
    const preferred = prefer ? [...clients].find(([c, id]) => id === prefer && !c.destroyed && !c.writableEnded)?.[0] : undefined;
    const res = preferred ?? activeClient();
    if (!res) return null;
    const known = tabs.get(res);
    if (known) return known.tab;
    const to = target(res);
    const told = new Set<() => void>();
    const tab: BrowserTab = {
      id: clients.get(res),
      emit: createEmitter(() => [to], o.log),
      onGone: (fn) => {
        const once = () => fn();
        told.add(once);
        return () => void told.delete(once);
      },
    };
    tabs.set(res, { tab, told });
    return tab;
  };

  const onTabUsed = (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST') return send(res, 405, 'Method not allowed', { allow: 'POST' });
    if (!sameToken(req.headers['x-oide-token'], token) || !isSameOrigin(req)) return send(res, 403, 'Forbidden');
    const id = tabId(req.headers['x-oide-tab']);
    if (id) tabUsed(id);
    res.writeHead(204, { ...BASE_HEADERS, 'cache-control': 'no-store' });
    res.end();
  };

  const onEvents = (req: IncomingMessage, res: ServerResponse, url: URL) => {
    if (!sameToken(url.searchParams.get('token'), token)) return send(res, 403, 'Forbidden');
    if (!isSameOrigin(req)) return send(res, 403, 'Forbidden');
    res.writeHead(200, {
      ...BASE_HEADERS,
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      // nginx: do not buffer the stream.
      'x-accel-buffering': 'no',
    });
    res.socket?.setNoDelay(true);
    res.socket?.setTimeout(0);
    res.write('retry: 2000\n\n');
    const id = tabId(url.searchParams.get('tab'));
    // The tab is back before its old stream was seen to close (a lost network): that one is over.
    if (id) {
      for (const [old, oldId] of [...clients]) {
        if (oldId !== id) continue;
        leave(old);
        old.destroy();
      }
    }
    // The ids of the dialogs still open: a tab drops any it shows that closed while it was away.
    writeEvent(res, { instance, dialogs: o.openDialogs().map((d) => d.id) }, 'hello');
    clients.set(res, id);
    if (id) o.onTab?.(id, true);
    for (const d of o.openDialogs()) writeEvent(res, { event: 'web.dialog', payload: d });
    const beat = setInterval(() => {
      if (!res.destroyed) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    beat.unref?.();
    const done = () => {
      clearInterval(beat);
      leave(res);
    };
    req.on('close', done);
    res.on('close', done);
  };

  const onInvoke = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST') return send(res, 405, 'Method not allowed', { allow: 'POST' });
    if (!sameToken(req.headers['x-oide-token'], token) || !isSameOrigin(req)) return send(res, 403, 'Forbidden');
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(res, 415, 'Expected application/json');
    let request: unknown;
    try {
      request = JSON.parse((await readBody(req, MAX_INVOKE_BYTES)).toString('utf8'));
    } catch (err) {
      const status = (err as { status?: number }).status ?? 400;
      return json(res, status, { ok: false, error: { message: status === 413 ? 'Request too large' : 'Malformed request', code: 'bad_request' } });
    }
    const tab = tabId(req.headers['x-oide-tab']);
    // Asking the orchestrator is a use: a tab reports its input only every few seconds.
    if (tab && asksOrchestrator(request)) tabUsed(tab);
    const command = request && typeof request === 'object' ? (request as { command?: unknown }).command : undefined;
    const vaultProof = req.headers['x-oide-vault-proof'];
    const result = await o.router.dispatch(request, {
      senderId: 1,
      frameUrl: 'oide-web:',
      secure: isSecure(req),
      ...(tab ? { tab } : {}),
      ...(typeof vaultProof === 'string' ? { vaultProof } : {}),
    });
    json(res, 200, result.ok ? { ok: true, value: webOutput(command, result.value, frameKey) } : result);
  };

  // No Cross-Origin-Resource-Policy here: a sandboxed frame page has an opaque origin, so its own
  // styles, images and scripts are cross-origin requests that `same-origin` would block.
  const frameResponse = (res: ServerResponse, body: string | Buffer, mime: string, csp: string) =>
    send(res, 200, body, { 'content-type': mime, 'content-security-policy': frameCsp(csp) });

  const onArtifactFrame = async (res: ServerResponse, rest: string) => {
    const runtime = existsSync(o.runtimeFile) ? o.runtimeFile : undefined;
    const hit = await resolveArtifactRequest(o.artifacts(), `${ARTIFACT_SCHEME}://${rest}`, runtime, o.previewDrafts?.());
    if (!hit) return send(res, 404, 'Not found');
    const body = 'body' in hit ? hit.body : await readFile(hit.file);
    const id = artifactIdOfUrl(`${ARTIFACT_SCHEME}://${rest}`);
    frameResponse(res, body, hit.mime, id && o.artifactCsp ? o.artifactCsp(id) : ARTIFACT_CSP);
  };

  const onExtensionFrame = async (res: ServerResponse, rest: string) => {
    const hit = resolveExtensionUrl(o.extensionUi, `${EXTENSION_SCHEME}://${rest}`);
    if (!hit) return send(res, 404, 'Not found');
    frameResponse(res, await readFile(hit.file), hit.mime, hit.csp);
  };

  const onStatic = async (res: ServerResponse, path: string) => {
    if (path === '/' || path === '/index.html') {
      const html = await loadIndex();
      return send(res, 200, html, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': appCsp(), 'x-frame-options': 'DENY' });
    }
    const file = staticFile(o.rendererDir, path);
    const st = file ? await stat(file).catch(() => undefined) : undefined;
    if (!file || !st?.isFile()) return send(res, 404, 'Not found');
    const mime = STATIC_MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    // Vite's hashed bundles never change; anything else is checked again.
    const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    send(res, 200, await readFile(file), { 'content-type': mime, 'cache-control': cache, 'cross-origin-resource-policy': 'same-origin' });
  };

  const server = createServer((req, res) => {
    const handle = async () => {
      const url = new URL(req.url ?? '/', 'http://oide.invalid');
      const path = url.pathname;
      // Health checks (Docker) answer on any host name; nothing else does when hosts are restricted.
      if (path === '/_oide/health') return json(res, 200, { ok: true });
      if (o.allowedHosts && !o.allowedHosts.includes(requestHost(req))) return send(res, 421, 'Unknown host');
      if (path === '/_oide/invoke') return onInvoke(req, res);
      if (path === '/_oide/tab') return onTabUsed(req, res);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { allow: 'GET, HEAD' });
      if (path === '/_oide/events') return onEvents(req, res, url);
      // The raw (still percent-encoded) path: the scheme resolvers decode it themselves.
      if (path.startsWith('/_frame/')) {
        // Only with this run's frame key (constant-time), so other sites cannot embed frame files.
        const key = path.slice('/_frame/'.length).split('/')[0] ?? '';
        if (!sameToken(key, frameKey)) return send(res, 404, 'Not found');
        const rest = path.slice(framePrefix.length);
        if (rest.startsWith('artifact/')) return onArtifactFrame(res, rest.slice('artifact/'.length));
        if (rest.startsWith('ext/')) return onExtensionFrame(res, rest.slice('ext/'.length));
        return send(res, 404, 'Not found');
      }
      const appFile = Object.hasOwn(WEB_APP_FILES, path) ? WEB_APP_FILES[path] : undefined;
      if (appFile) return send(res, 200, appFile.body, { 'content-type': appFile.type, 'cache-control': 'no-cache', ...(appFile.csp ? { 'content-security-policy': appFile.csp } : {}) });
      if (path === `/${PICKER_PATH}`) return send(res, 200, PICKER_SOURCE, { 'content-type': 'text/javascript; charset=utf-8' });
      if (path === `/${NET_PATH}`) return send(res, 200, NET_SOURCE, { 'content-type': 'text/javascript; charset=utf-8' });
      if (path === `/${REACT_RUNTIME_PATH}`) {
        const runtime = await readFile(o.runtimeFile).catch(() => null);
        if (!runtime) return send(res, 404, 'Not found');
        return send(res, 200, runtime, { 'content-type': 'text/javascript; charset=utf-8' });
      }
      return onStatic(res, path);
    };
    handle().catch((err: unknown) => {
      o.log.error('[web] request failed', req.method, (req.url ?? '').split('?')[0], err);
      send(res, 500, 'Internal error');
    });
  });
  // Event streams stay open; requests themselves must arrive in time.
  server.requestTimeout = 120_000;
  server.headersTimeout = 30_000;

  return {
    server,
    token,
    targets: () => [...clients.keys()].map(target),
    activeTarget: () => {
      const res = activeClient();
      return res && target(res);
    },
    activeTab,
    clientCount: () => clients.size,
    closeClients: () => {
      for (const c of clients.keys()) c.end();
      clients.clear();
    },
  };
}
