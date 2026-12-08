import { describe, expect, it, vi } from 'vitest';

/**
 * ADR 0041: `capture_page` renders a page of the project's dev server, which may be code the agent just
 * wrote, in a hidden window. It is treated as hostile, like the BrowserWindow hardening tests treat
 * the app's own windows: sandboxed, no Node, no preload, its own in-memory session with every
 * permission denied and every download cancelled, no window.open, no navigation, redirect or frame
 * off its first origin, and no network beyond loopback.
 */

type Handler = (...args: unknown[]) => unknown;
const state = vi.hoisted(() => ({
  partitions: [] as Array<{ name: string; opts: unknown }>,
  sessions: [] as Array<Record<string, unknown>>,
  windows: [] as Array<{ opts: { webPreferences: Record<string, unknown> } & Record<string, unknown>; wc: Record<string, unknown>; handlers: Map<string, Handler[]>; destroyed: boolean; url?: string; contentSize: [number, number] }>,
  created: [] as Handler[],
  /** Windows shrinks a new window to fit this display (a resize after creation is not clamped). */
  screen: { width: 1024, height: 768 },
}));

vi.mock('electron', () => {
  const makeSession = () => {
    const s: Record<string, unknown> = { handlers: {} as Record<string, Handler>, events: {} as Record<string, Handler>, proxy: undefined, cleared: 0 };
    s.setPermissionRequestHandler = (fn: Handler) => void ((s.handlers as Record<string, Handler>).request = fn);
    s.setPermissionCheckHandler = (fn: Handler) => void ((s.handlers as Record<string, Handler>).check = fn);
    s.setDevicePermissionHandler = (fn: Handler) => void ((s.handlers as Record<string, Handler>).device = fn);
    s.on = (ev: string, fn: Handler) => void ((s.events as Record<string, Handler>)[ev] = fn);
    s.webRequest = {
      onBeforeRequest: (fn: Handler) => void ((s.handlers as Record<string, Handler>).beforeRequest = fn),
      onBeforeSendHeaders: (fn: Handler) => void ((s.handlers as Record<string, Handler>).beforeSendHeaders = fn),
      onHeadersReceived: (fn: Handler) => void ((s.handlers as Record<string, Handler>).headers = fn),
    };
    s.setProxy = async (cfg: unknown) => void (s.proxy = cfg);
    s.clearStorageData = async () => void (s.cleared = (s.cleared as number) + 1);
    s.clearCache = async () => undefined;
    s.clearAuthCache = async () => undefined;
    s.clearHostResolverCache = async () => undefined;
    s.closeAllConnections = async () => void (s.closed = ((s.closed as number | undefined) ?? 0) + 1);
    return s;
  };
  class BrowserWindow {
    webContents: Record<string, unknown>;
    private rec: (typeof state.windows)[number];
    constructor(opts: (typeof state.windows)[number]['opts']) {
      const handlers = new Map<string, Handler[]>();
      const wc: Record<string, unknown> = {
        on: (ev: string, fn: Handler) => void handlers.set(ev, [...(handlers.get(ev) ?? []), fn]),
        once: (ev: string, fn: Handler) => void handlers.set(ev, [...(handlers.get(ev) ?? []), fn]),
        setWindowOpenHandler: (fn: Handler) => void ((wc as { openHandler?: Handler }).openHandler = fn),
        setAudioMuted: () => undefined,
        setWebRTCIPHandlingPolicy: () => undefined,
      };
      this.webContents = wc;
      const size = (k: 'width' | 'height') => Math.min(Number(opts[k] ?? 800), state.screen[k]);
      this.rec = { opts, wc, handlers, destroyed: false, contentSize: [size('width'), size('height')] };
      state.windows.push(this.rec);
      for (const fn of state.created) fn({}, wc);
    }
    loadURL(url: string) {
      this.rec.url = url;
      return Promise.resolve();
    }
    getContentSize() {
      return [...this.rec.contentSize];
    }
    setContentSize(width: number, height: number) {
      this.rec.contentSize = [width, height];
    }
    isDestroyed() {
      return this.rec.destroyed;
    }
    destroy() {
      this.rec.destroyed = true;
    }
  }
  return {
    app: { on: (ev: string, fn: Handler) => void (ev === 'web-contents-created' && state.created.push(fn)) },
    shell: { openExternal: vi.fn() },
    BrowserWindow,
    session: {
      defaultSession: { setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined, setProxy: async () => undefined, webRequest: { onHeadersReceived: () => undefined } },
      fromPartition: (name: string, opts: unknown) => {
        state.partitions.push({ name, opts });
        const s = makeSession();
        state.sessions.push(s);
        return s;
      },
    },
  };
});

const { hardenApp } = await import('../../apps/desktop/src/main/security/hardening.js');
const { CAPTURE_SANDBOX_CSP, captureArtifactPage, captureLoopbackPage, captureRequestAllowed } = await import('../../apps/desktop/src/main/services/page-capture-window.js');
const { NO_NETWORK_PROXY } = await import('../../apps/desktop/src/main/security/proxy.js');
await hardenApp({ isAppUrl: (u) => u.startsWith('http://localhost:5173/'), dev: true });

const evt = () => {
  const e = { defaultPrevented: false, preventDefault: () => void (e.defaultPrevented = true) };
  return e;
};
const fire = (w: (typeof state.windows)[number], ev: string, ...args: unknown[]) => {
  for (const fn of w.handlers.get(ev) ?? []) fn(...args);
};

async function start(url = 'http://localhost:3000/settings') {
  const before = state.windows.length;
  const p = captureLoopbackPage({ url, width: 1280, height: 800, fullPage: false });
  await vi.waitFor(() => expect(state.windows.length).toBe(before + 1));
  return { p, w: state.windows.at(-1)!, ses: state.sessions.at(-1)! };
}

describe('capture window hardening (ADR 0041)', () => {
  it('is a hidden, offscreen, sandboxed window with no Node, no preload and web security on', async () => {
    const { w, p } = await start();
    expect(w.opts.show).toBe(false);
    const wp = w.opts.webPreferences;
    expect(wp).toMatchObject({ offscreen: true, contextIsolation: true, sandbox: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, devTools: false });
    expect(wp.preload).toBeUndefined();
    // No alert / confirm / prompt box, whatever the page's CSP.
    expect(wp.disableDialogs).toBe(true);
    expect(w.url).toBe('http://localhost:3000/settings');
    // The page renders at the size asked for, even on a display smaller than that.
    expect(w.contentSize).toEqual([1280, 800]);
    fire(w, 'did-fail-load', {}, -102, 'refused', 'http://localhost:3000/settings', true);
    await expect(p).resolves.toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(/Nothing answered/) });
    expect(w.destroyed).toBe(true);
  });

  it('uses its own in-memory session (never the app session), wiped before and after every capture, one capture at a time', async () => {
    const one = await start();
    // One partition for every capture (Electron never frees one), in memory, not the default session.
    expect(state.partitions).toHaveLength(1);
    expect(state.partitions[0]!.name).not.toMatch(/^persist:/);
    expect(state.partitions[0]!.opts).toMatchObject({ cache: false });
    expect(one.w.opts.webPreferences.session).toBe(one.ses);
    const wipedBefore = one.ses.cleared as number;
    expect(wipedBefore).toBeGreaterThanOrEqual(1);
    // A second capture waits for the first; no request of anyone goes out in between.
    const second = captureLoopbackPage({ url: 'http://127.0.0.1:4000/', width: 800, height: 600, fullPage: false });
    await new Promise((r) => setTimeout(r, 20));
    expect(state.windows.at(-1)).toBe(one.w);
    fire(one.w, 'did-fail-load', {}, -2, 'x', '', true);
    await one.p;
    await vi.waitFor(() => expect(state.windows.at(-1)).not.toBe(one.w));
    const two = state.windows.at(-1)!;
    expect(two.opts.webPreferences.session).toBe(one.ses);
    // Wiped after the first and before the second: storage, and the open connections.
    expect(one.ses.cleared as number).toBeGreaterThanOrEqual(wipedBefore + 2);
    expect(one.ses.closed as number).toBeGreaterThanOrEqual(3);
    let between: { cancel: boolean } | undefined;
    // The request filter follows the capture now running.
    (one.ses.handlers as Record<string, Handler>).beforeRequest!({ url: 'http://localhost:3000/', resourceType: 'mainFrame' }, (r: typeof between) => void (between = r));
    expect(between).toEqual({ cancel: true });
    fire(two, 'did-fail-load', {}, -2, 'x', '', true);
    await second;
    (one.ses.handlers as Record<string, Handler>).beforeRequest!({ url: 'http://127.0.0.1:4000/', resourceType: 'mainFrame' }, (r: typeof between) => void (between = r));
    expect(between).toEqual({ cancel: true });
  });

  it('denies every permission and cancels every download', async () => {
    const { ses, w, p } = await start();
    const h = ses.handlers as Record<string, Handler>;
    for (const perm of ['media', 'geolocation', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']) {
      let answer: boolean | undefined;
      h.request!({}, perm, (ok: boolean) => void (answer = ok), { requestingUrl: 'http://localhost:3000/', isMainFrame: true });
      expect(answer).toBe(false);
      expect(h.check!({}, perm, 'http://localhost:3000', {})).toBe(false);
    }
    expect(h.device!({})).toBe(false);
    const e = evt();
    const item = { cancel: vi.fn() };
    (ses.events as Record<string, Handler>)['will-download']!(e, item);
    expect(e.defaultPrevented).toBe(true);
    expect(item.cancel).toHaveBeenCalled();
    fire(w, 'did-fail-load', {}, -2, 'x', '', true);
    await p;
  });

  it('has no network beyond loopback, and adds a CSP sandbox (no modals, popups or downloads) to every page', async () => {
    const { ses, w, p } = await start();
    expect(ses.proxy).toEqual({ ...NO_NETWORK_PROXY });
    let out: { responseHeaders: Record<string, string[]> } | undefined;
    (ses.handlers as Record<string, Handler>).headers!({ resourceType: 'mainFrame', responseHeaders: { 'content-security-policy': ["default-src 'self'"] } }, (r: typeof out) => void (out = r));
    expect(out!.responseHeaders['content-security-policy']).toEqual(["default-src 'self'", CAPTURE_SANDBOX_CSP]);
    expect(CAPTURE_SANDBOX_CSP).toBe('sandbox allow-scripts allow-same-origin');
    // A service worker could build documents that never pass through webRequest (no CSP sandbox): its script is refused.
    const send = (requestHeaders: Record<string, string>) => {
      let r: { cancel?: boolean } | undefined;
      (ses.handlers as Record<string, Handler>).beforeSendHeaders!({ url: 'http://localhost:3000/sw.js', requestHeaders }, (x: typeof r) => void (r = x));
      return r;
    };
    expect(send({ 'Service-Worker': 'script' })).toEqual({ cancel: true });
    expect(send({ Accept: 'text/html' })).toEqual({ requestHeaders: { Accept: 'text/html' } });
    fire(w, 'did-fail-load', {}, -2, 'x', '', true);
    await p;
  });

  it('cannot open windows, and is cut off when it navigates or redirects to another origin', async () => {
    const { w, p } = await start();
    expect((w.wc.openHandler as Handler)({ url: 'http://localhost:3000/popup' })).toEqual({ action: 'deny' });
    // Same origin: allowed (a SPA's own /login), by the window and by the process-wide guard.
    const same = evt();
    fire(w, 'will-navigate', same, 'http://localhost:3000/login');
    expect(same.defaultPrevented).toBe(false);
    // Another site: prevented and reported as refused.
    const away = evt();
    fire(w, 'will-redirect', away, 'http://example.com/', false, true);
    expect(away.defaultPrevented).toBe(true);
    await expect(p).resolves.toMatchObject({ ok: false, reason: 'refused', message: expect.stringMatching(/tried to leave http:\/\/localhost:3000/) });
    expect(w.destroyed).toBe(true);
  });

  it('even the oIDE dev-server URL counts as another origin for a capture', async () => {
    const { w, p } = await start();
    const e = evt();
    fire(w, 'will-navigate', e, 'http://localhost:5173/');
    expect(e.defaultPrevented).toBe(true);
    await expect(p).resolves.toMatchObject({ ok: false, reason: 'refused' });
  });

  it('keeps frames on the first origin and other requests on loopback', () => {
    const first = new URL('http://localhost:3000/');
    expect(captureRequestAllowed(first, 'http://localhost:3000/app.js', 'script')).toBe(true);
    expect(captureRequestAllowed(first, 'http://127.0.0.1:8080/api', 'xhr')).toBe(true);
    expect(captureRequestAllowed(first, 'ws://localhost:3000/hmr', 'webSocket')).toBe(true);
    expect(captureRequestAllowed(first, 'data:image/png;base64,AAAA', 'image')).toBe(true);
    expect(captureRequestAllowed(first, 'http://localhost:3000/frame', 'subFrame')).toBe(true);
    // Another local service framed into the screenshot: cancelled.
    expect(captureRequestAllowed(first, 'http://localhost:8080/admin', 'subFrame')).toBe(false);
    expect(captureRequestAllowed(first, 'data:text/html,<h1>x</h1>', 'subFrame')).toBe(false);
    expect(captureRequestAllowed(first, 'https://fonts.example.com/a.woff2', 'font')).toBe(false);
    expect(captureRequestAllowed(first, 'http://192.168.1.2/x.png', 'image')).toBe(false);
    expect(captureRequestAllowed(first, 'http://api.localhost:3000/', 'xhr')).toBe(false);
    expect(captureRequestAllowed(first, 'file:///etc/passwd', 'other')).toBe(false);
    expect(captureRequestAllowed(first, 'http://localhost:3000/../', 'mainFrame')).toBe(true);
    expect(captureRequestAllowed(first, 'http://localhost:3001/', 'mainFrame')).toBe(false);
  });

  it('times out after 15 seconds', async () => {
    vi.useFakeTimers();
    try {
      const p = captureLoopbackPage({ url: 'http://localhost:3000/', width: 1280, height: 800, fullPage: false });
      await vi.advanceTimersByTimeAsync(15_001);
      await expect(p).resolves.toMatchObject({ ok: false, reason: 'timeout' });
      expect(state.windows.at(-1)!.destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('design capture window (artifact_capture, ADR 0041 amendment 2026-12-08)', () => {
  async function startArtifact(url = 'oide-artifact://art-1/pricing.html') {
    const before = state.windows.length;
    const p = captureArtifactPage({ url, width: 390, height: 844, fullPage: false });
    await vi.waitFor(() => expect(state.windows.length).toBe(before + 1));
    return { p, w: state.windows.at(-1)! };
  }

  it("renders only oide-artifact:// pages, in the same hardened hidden window, on the default session (the artifact's own CSP)", async () => {
    const before = state.windows.length;
    for (const url of ['http://localhost:3000/', 'file:///etc/passwd', 'https://example.com/', 'not a url']) {
      await expect(captureArtifactPage({ url, width: 1280, height: 800, fullPage: false })).resolves.toMatchObject({ ok: false, reason: 'refused' });
    }
    expect(state.windows.length).toBe(before);
    const { w, p } = await startArtifact();
    expect(w.opts.show).toBe(false);
    expect(w.opts.webPreferences).toMatchObject({ offscreen: true, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false, disableDialogs: true });
    // The default session serves oide-artifact:// with cspFor(id): no capture partition, no new network.
    expect(w.opts.webPreferences.session).toBeUndefined();
    expect(w.url).toBe('oide-artifact://art-1/pricing.html');
    expect(w.contentSize).toEqual([390, 844]);
    fire(w, 'did-fail-load', {}, -6, 'not found', w.url, true);
    await expect(p).resolves.toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(/not a file of the design/) });
    expect(w.destroyed).toBe(true);
  });

  it('may not navigate, redirect, open windows or attach a webview', async () => {
    const { w, p } = await startArtifact();
    expect((w.wc.openHandler as Handler)({ url: 'https://example.com/' })).toEqual({ action: 'deny' });
    for (const ev of ['will-navigate', 'will-redirect']) {
      const e = evt();
      fire(w, ev, e, 'oide-artifact://art-2/index.html');
      expect(e.defaultPrevented, ev).toBe(true);
    }
    const e = evt();
    fire(w, 'will-attach-webview', e);
    expect(e.defaultPrevented).toBe(true);
    fire(w, 'did-fail-load', {}, -2, 'x', '', true);
    await p;
  });
});
