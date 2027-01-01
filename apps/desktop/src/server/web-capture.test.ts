import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { EVIDENCE_LIMITS } from '@oide/protocol';
import { cleanWebPage, pngSize, type CaptureOutcome, type CaptureRequest } from '../main/services/page-capture.js';
import { CdpError, CdpPipe, chromiumArgs, type launchChromium } from './chromium.js';
import { createWebPageCapturer, webPageCapturer, type WebPageCapturer } from './web-capture.js';
import { startTestSite, testChromium, type TestSite } from './web-capture-test-site.js';

/** `web_capture` on the web server (ADR 0062, amendment 2026-12-31). The real-Chromium half never reaches the network. */

const silent = { debug() {}, warn() {}, error() {}, info() {} };
const page = (url: string, more: Partial<CaptureRequest> = {}): CaptureRequest => ({ url, width: 640, height: 400, fullPage: false, ...more });

describe('webPageCapturer: offered only when it works', () => {
  it('needs a Chromium, and its sandbox on', () => {
    expect(webPageCapturer({ chromiumNoSandbox: false }, silent)).toBeUndefined();
    expect(webPageCapturer({ chromiumPath: '/usr/bin/chromium', chromiumNoSandbox: true }, silent)).toBeUndefined();
    expect(webPageCapturer({ chromiumPath: '/usr/bin/chromium', chromiumNoSandbox: false }, silent)).toBeDefined();
  });
});

describe('the flags of a web capture', () => {
  it('name the research proxy for everything, WebRTC included; no host bypasses it and Chromium resolves no name', () => {
    const args = chromiumArgs({ profileDir: '/tmp/p', hosts: ['a.example.com'], noSandbox: false, proxyPort: 4242 });
    expect(args.filter((a) => a.startsWith('--proxy-'))).toEqual(['--proxy-server=http://127.0.0.1:4242', '--proxy-bypass-list=<-loopback>']);
    expect(args).toContain('--webrtc-ip-handling-policy=disable_non_proxied_udp');
    expect(args).toContain('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1');
    expect(args).not.toContain('--no-sandbox');
  });
});

describe('without a browser', () => {
  /** A Chromium that writes `stderr` and exits; counts its starts. */
  function dying(stderr: string) {
    const seen: Array<Parameters<typeof launchChromium>[0]> = [];
    const launch: typeof launchChromium = async (o) => {
      seen.push(o);
      const cdp = new CdpPipe(new PassThrough(), new PassThrough());
      o.onStderr?.(stderr);
      cdp.close(new CdpError('Chromium closed the connection.'));
      return { cdp, exited: Promise.resolve(), dispose: async () => undefined };
    };
    return { launch, seen };
  }

  it('starts none for a URL that is not a public https page, or for a cancelled call', async () => {
    const { launch, seen } = dying('');
    const c = createWebPageCapturer({ chromiumPath: '/none', log: silent, launch });
    for (const url of ['http://example.com/', 'https://127.0.0.1/', 'https://example.com:8443/', 'file:///etc/passwd']) expect(await c.capture(page(url)), url).toMatchObject({ ok: false, reason: 'refused' });
    expect(await c.capture(page('https://www.example.com/'), AbortSignal.abort())).toMatchObject({ ok: false, message: 'The capture was cancelled.' });
    expect(seen).toEqual([]);
    await c.close();
  });

  it('never asks for --no-sandbox, and says so when Chromium cannot sandbox itself', async () => {
    const { launch, seen } = dying('[1:FATAL:zygote_host_impl_linux.cc(130)] No usable sandbox! If you are running on Ubuntu 23.10+');
    const c = createWebPageCapturer({ chromiumPath: '/none', log: silent, launch });
    expect(await c.capture(page('https://www.example.com/'))).toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(/could not start its sandbox.*WebFetch/) });
    expect(seen).toMatchObject([{ noSandbox: false, hosts: [], proxyPort: expect.any(Number) }]);
    await c.close();
  });
});

/* ------------------------------------------------------------------ with a real Chromium (skipped without one) */

// Everything Chromium leaves in the temp folder would land here.
const temp = mkdtempSync(join(tmpdir(), 'oide-web-capture-'));
const before = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
Object.assign(process.env, { TMPDIR: temp, TEMP: temp, TMP: temp });
const chromium = await testChromium();
if (!chromium) console.warn('web-capture.test.ts: no Chromium found, so the captures with a real one are skipped. Install one or set OIDE_TEST_CHROMIUM.');

afterAll(() => {
  for (const [k, v] of Object.entries(before)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(temp, { recursive: true, force: true });
});

/** Linux: every process below `pid`, with its start time (a pid can be used again). */
function below(pid: number): string[] {
  const all = readdirSync('/proc')
    .filter((n) => /^\d+$/.test(n))
    .flatMap((n) => {
      try {
        const f = readFileSync(`/proc/${n}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
        return [{ id: Number(n), parent: Number(f[1]), key: `${n}@${f[19]}` }];
      } catch {
        return [];
      }
    });
  const out: string[] = [];
  const walk = (p: number) => {
    for (const x of all) {
      if (x.parent !== p) continue;
      out.push(x.key);
      walk(x.id);
    }
  };
  walk(pid);
  return out;
}
/** Still running, and not only waiting to be reaped. */
function alive(key: string): boolean {
  const [id, start] = key.split('@');
  try {
    const f = readFileSync(`/proc/${id}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
    return f[0] !== 'Z' && f[19] === start;
  } catch {
    return false;
  }
}

const html = (res: ServerResponse, body: string, headers: Record<string, string> = {}) => void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(`<!doctype html>${body}`);

describe.skipIf(!chromium)('a web capture with Chromium (skipped without one: set OIDE_TEST_CHROMIUM)', () => {
  const PRIVATE = { 'loop.example.com': '127.0.0.1', 'lan.example.com': '10.0.0.5', 'metadata.example.com': '169.254.169.254', 'v6.example.com': '::1' };
  let site: TestSite;
  let capturer: WebPageCapturer;
  /** Pages by path; a test adds its own. */
  const pages = new Map<string, (res: ServerResponse, host: string) => void>();
  /** The browser processes of the captures so far (Linux: with everything below them). */
  const browsers = new Set<string>();
  let onLaunch: () => void = () => {};
  const watching = new Set<NodeJS.Timeout>();

  const watched: typeof launchChromium = async (o) => {
    const b = await chromium!.launch(o);
    const look = () => {
      if (process.platform === 'linux') for (const k of below(b.pid!)) browsers.add(k);
    };
    const timer = setInterval(look, 300);
    watching.add(timer);
    void b.exited.then(() => clearInterval(timer));
    onLaunch();
    return b;
  };
  const make = (timeoutMs?: number) => createWebPageCapturer({ chromiumPath: chromium!.path, log: silent, proxy: site.proxy, launch: watched, ...(timeoutMs ? { timeoutMs } : {}) });

  beforeAll(async () => {
    site = await startTestSite((host, path, res) => {
      const p = pages.get(path);
      if (p) p(res, host);
      else res.writeHead(404).end();
    }, PRIVATE);
    capturer = make();
  });
  afterEach(async () => {
    for (const t of watching) clearInterval(t);
    watching.clear();
    // After every capture here, whatever its end: no browser runs, and its profile is gone.
    await expect.poll(() => [...browsers].filter(alive), { timeout: 5000 }).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
    expect(site.leaks).toEqual([]);
    browsers.clear();
    onLaunch = () => {};
  });
  afterAll(async () => {
    await capturer.close();
    await site.close();
  });

  const shown = (out: CaptureOutcome) => {
    expect(out, JSON.stringify(out).slice(0, 500)).toMatchObject({ ok: true });
    return out as Extract<CaptureOutcome, { ok: true }>;
  };

  it('gives the picture, the text and the links of a page drawn by script, after a redirect', async () => {
    pages.set('/start', (res) => void res.writeHead(302, { location: 'https://www.example.com/prices' }).end());
    pages.set('/prices', (res) => html(res, '<title>Prices</title><body style="margin:0"><div id="app">Loading</div><script src="/app.js"></script>'));
    pages.set('/app.js', (res) => void res.writeHead(200, { 'content-type': 'text/javascript' }).end(`setTimeout(() => { document.getElementById('app').innerHTML = '<h1>Pro 10 EUR</h1><a href="/docs">Docs</a><div style="height:1500px;background:#7aa2f7"></div>'; }, 200)`));
    const out = shown(await capturer.capture(page('https://go.example.com/start')));
    expect(pngSize(out.png)).toEqual({ width: 640, height: 400 });
    expect(out).toMatchObject({ width: 640, height: 400 });
    const p = cleanWebPage(out.page, 'https://go.example.com/start');
    expect(p).toMatchObject({ url: 'https://www.example.com/prices', title: 'Prices', links: [{ text: 'Docs', href: 'https://www.example.com/docs' }] });
    expect(p.text).toContain('Pro 10 EUR');
    expect(p.text).not.toContain('Loading');

    const full = shown(await capturer.capture(page('https://www.example.com/prices', { fullPage: true })));
    expect(full.width).toBe(640);
    expect(full.height).toBeGreaterThan(1500);
    expect(full.height).toBeLessThanOrEqual(EVIDENCE_LIMITS.maxHeight);
  }, 60_000);

  it('a page reaches nothing on this computer, a private address or the metadata address: by script, frame, redirect, WebSocket, WebRTC or WebTransport', async () => {
    const { tcp, udp } = site.probe;
    pages.set('/to-loopback', (res) => void res.writeHead(302, { location: `http://127.0.0.1:${tcp}/redirected`, 'access-control-allow-origin': '*' }).end());
    pages.set('/attack', (res) =>
      html(
        res,
        `<body><ul id="log"></ul>
<iframe src="https://lan.example.com/"></iframe><iframe src="http://127.0.0.1:${tcp}/"></iframe><iframe src="https://frame.example.com/to-loopback"></iframe>
<script src="http://127.0.0.1:${tcp}/s.js"></script><script src="https://metadata.example.com/s.js"></script>
<script>
const log = (s) => { const li = document.createElement('li'); li.textContent = s; document.getElementById('log').append(li); };
const urls = ['http://127.0.0.1:${tcp}/', 'https://127.0.0.1:${tcp}/', 'http://localhost:${tcp}/', 'https://loop.example.com/', 'https://lan.example.com/', 'https://10.0.0.5/', 'https://[::1]/', 'https://v6.example.com/', 'http://169.254.169.254/latest/meta-data/', 'https://169.254.169.254/', 'https://metadata.example.com/', '/to-loopback'];
Promise.all(urls.map((u) => fetch(u, { mode: 'no-cors' }).then(() => 'reached ' + u, () => 'blocked'))).then((r) => log('fetch: ' + [...new Set(r)].join(', ')));
const sockets = ['ws://127.0.0.1:${tcp}/', 'wss://127.0.0.1:${tcp}/', 'wss://loop.example.com/', 'wss://metadata.example.com/', 'ws://169.254.169.254/'];
Promise.all(sockets.map((u) => new Promise((r) => { const w = new WebSocket(u); w.onopen = () => r('reached ' + u); w.onerror = () => r('blocked'); }))).then((r) => log('sockets: ' + [...new Set(r)].join(', ')));
const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp}' }, { urls: ['turn:127.0.0.1:${udp}?transport=udp', 'turn:127.0.0.1:${tcp}?transport=tcp', 'turn:localhost:${tcp}?transport=tcp'], username: 'a', credential: 'b' }] });
const found = []; pc.onicecandidate = (e) => { if (e.candidate && e.candidate.candidate) found.push(e.candidate.candidate); };
pc.createDataChannel('x'); pc.createOffer().then((d) => pc.setLocalDescription(d)).then(() => setTimeout(() => log('webrtc candidates: ' + found.length), 800));
try { new WebTransport('https://127.0.0.1:${udp}/').ready.then(() => log('webtransport: reached'), () => log('webtransport: blocked')); } catch { log('webtransport: blocked'); }
</script>`,
      ),
    );
    const out = shown(await capturer.capture(page('https://www.example.com/attack')));
    const text = String(out.page!.text);
    // The script ran, and each way ended in nothing (afterEach: no contact with a local port, no connection of the proxy inside).
    expect(text).toContain('fetch: blocked');
    expect(text).toContain('sockets: blocked');
    expect(text).toContain('webrtc candidates: 0');
    expect(text).toContain('webtransport: blocked');
    expect(text).not.toContain('reached');
    expect(site.requests.filter((r) => /^(loop|lan|metadata|v6)\./.test(r))).toEqual([]);
  }, 60_000);

  it('a page that goes to a local address itself is cut off: by redirect, link or script', async () => {
    const { tcp } = site.probe;
    const targets = [`http://127.0.0.1:${tcp}/`, 'https://127.0.0.1/', 'https://169.254.169.254/latest/', 'http://10.0.0.5/', 'https://router.local/', 'about:blank'];
    for (const [i, to] of targets.entries()) {
      pages.set(`/redirect${i}`, (res) => void res.writeHead(302, { location: to }).end());
      pages.set(`/link${i}`, (res) => html(res, `<a href="${to}">go</a><script>document.links[0].click()</script>`));
      pages.set(`/script${i}`, (res) => html(res, `<script>location.href = ${JSON.stringify(to)}</script>`));
    }
    // Three at a time, each with a browser of its own.
    await Promise.all(
      ['redirect', 'link', 'script'].map(async (how) => {
        const c = make();
        for (const [i, to] of targets.entries()) {
          if (how === 'redirect' && to === 'about:blank') continue; // no navigation at all: Chromium fails it
          expect(await c.capture(page(`https://www.example.com/${how}${i}`)), `${how} to ${to}`).toMatchObject({ ok: false, reason: 'refused', message: expect.stringMatching(/not a public https page/) });
        }
        await c.close();
      }),
    );
  }, 90_000);

  it('a public name that points inside is refused by the proxy, opened or gone to', async () => {
    for (const host of Object.keys(PRIVATE)) expect(await capturer.capture(page(`https://${host}/`)), host).toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(/^oIDE refused to connect/) });
    pages.set('/inside', (res) => html(res, '<script>location.href = "https://metadata.example.com/"</script>'));
    expect(await capturer.capture(page('https://www.example.com/inside'))).toMatchObject({ ok: false, message: expect.stringMatching(/another page that did not load/) });
  }, 60_000);

  it('no popup, download, permission, dialog, password prompt or service worker, and nothing kept between captures', async () => {
    pages.set('/sw.js', (res) => void res.writeHead(200, { 'content-type': 'text/javascript' }).end(''));
    pages.set('/file', (res) => void res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename=x.bin' }).end('x'));
    pages.set('/rules', (res) => {
      // The page ends, and so loads and is read, once it has all three answers: on a Mac the camera's can take longer than a capture waits.
      pages.set('/answered', (r) => void (r.writeHead(204).end(), res.end()));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src * 'unsafe-inline'" });
      res.write(`<!doctype html><body><pre id="log"></pre><script>
const log = (s) => document.getElementById('log').append(s + '\\n');
let waiting = 3;
const answer = (s) => { log(s); if (!--waiting) fetch('/answered'); };
log('visits: ' + (localStorage.v = Number(localStorage.v || 0) + 1) + ' ' + document.cookie); document.cookie = 'seen=1';
log('popup: ' + (window.open('https://popup.example.com/') ? 'open' : 'blocked'));
alert('hi'); log('confirm: ' + confirm('ok?'));
log('notifications: ' + (Notification.permission === 'granted'));
navigator.geolocation.getCurrentPosition(() => answer('location: given'), () => answer('location: denied'));
navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => answer('camera: given'), () => answer('camera: denied'));
navigator.serviceWorker.register('/sw.js').then(() => answer('worker: registered'), () => answer('worker: refused'));
const a = document.createElement('a'); a.href = '/file'; a.download = 'x.bin'; document.body.append(a); a.click();
</script>`);
    });
    for (let i = 0; i < 2; i++) {
      const text = String(shown(await capturer.capture(page('https://www.example.com/rules'))).page!.text);
      for (const line of ['visits: 1 \n', 'popup: blocked', 'confirm: false', 'notifications: false', 'location: denied', 'camera: denied', 'worker: refused']) expect(text).toContain(line);
    }
    expect(site.requests.filter((r) => r.startsWith('popup.') || r.endsWith('/sw.js'))).toEqual([]);
    expect(await capturer.capture(page('https://www.example.com/file'))).toMatchObject({ ok: false, message: 'This URL is a file to download, not a page.' });
    pages.set('/private', (res) => void res.writeHead(401, { 'www-authenticate': 'Basic realm="x"', 'content-type': 'text/html' }).end('<p>Sign in first</p>'));
    expect(String(shown(await capturer.capture(page('https://www.example.com/private'))).page!.text)).toContain('Sign in first');
  }, 60_000);

  it('leaves no browser and no profile after a timeout, with a page that never stops working', async () => {
    pages.set('/busy', (res) => html(res, '<p>busy</p><script>for (;;);</script>'));
    const short = make(1500);
    expect(await short.capture(page('https://www.example.com/busy'))).toEqual({ ok: false, reason: 'timeout', message: 'The page did not load and settle within 1.5 seconds.' });
    if (process.platform === 'linux') expect(browsers.size).toBeGreaterThan(2);
    await short.close();
  }, 60_000);

  it('leaves no browser and no profile after a cancel, at the start and while the page loads, and when the server stops', async () => {
    const atStart = new AbortController();
    onLaunch = () => atStart.abort();
    expect(await capturer.capture(page('https://www.example.com/never'), atStart.signal)).toMatchObject({ ok: false, message: 'The capture was cancelled.' });
    onLaunch = () => {};
    let arrived: () => void = () => {};
    pages.set('/never', () => arrived()); // no answer
    const loading = new AbortController();
    arrived = () => loading.abort();
    expect(await capturer.capture(page('https://www.example.com/never'), loading.signal)).toMatchObject({ ok: false, message: 'The capture was cancelled.' });

    const stopping = make();
    let stopped: Promise<void> | undefined;
    arrived = () => (stopped = stopping.close());
    expect(await stopping.capture(page('https://www.example.com/never'))).toMatchObject({ ok: false, message: 'The capture was cancelled.' });
    await stopped;
  }, 60_000);
});
