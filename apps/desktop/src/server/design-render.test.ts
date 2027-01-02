import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { artifactCsp } from '../main/services/artifact-network.js';
import { CdpError, CdpPipe, chromiumArgs, chromiumEnv, findChromium, type launchChromium } from './chromium.js';
import { chromiumSandboxUnusable, createDesignRenderer, DESIGN_ORIGIN, designPageUrl, routeRequest, SANDBOX_UNUSABLE_MESSAGE, type ResolvedFile } from './design-render.js';
import { startTestSite } from './web-capture-test-site.js';

const silent = { debug() {}, warn() {}, error() {}, info() {} };

describe('routeRequest', () => {
  const hosts = ['fonts.example.com'];
  it('answers the design origin from the artifact, GET and HEAD only', () => {
    expect(routeRequest('a1', hosts, `${DESIGN_ORIGIN}/pages/home.html`, 'GET', 'Document')).toEqual({ kind: 'artifact', url: 'oide-artifact://a1/pages/home.html' });
    expect(routeRequest('a1', hosts, `${DESIGN_ORIGIN}/__oide/react-runtime.js`, 'HEAD', 'Script')).toEqual({ kind: 'artifact', url: 'oide-artifact://a1/__oide/react-runtime.js' });
    expect(routeRequest('a1', hosts, `${DESIGN_ORIGIN}/x`, 'POST', 'XHR')).toEqual({ kind: 'block' });
  });
  it('keeps the path encoded and the id encoded', () => {
    expect(routeRequest('a b', hosts, `${DESIGN_ORIGIN}/my%20page.html`, 'GET', 'Document')).toEqual({ kind: 'artifact', url: 'oide-artifact://a%20b/my%20page.html' });
  });
  it('lets out only subresources of allowed hosts, over https on the default port', () => {
    expect(routeRequest('a1', hosts, 'https://fonts.example.com/a.woff2', 'GET', 'Font')).toEqual({ kind: 'continue' });
    expect(routeRequest('a1', hosts, 'https://fonts.example.com:8443/a.woff2', 'GET', 'Font')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'http://fonts.example.com/a.woff2', 'GET', 'Font')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'https://user:pw@fonts.example.com/a.woff2', 'GET', 'Font')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'https://fonts.example.com/', 'GET', 'Document')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'https://evil.example.com/x', 'GET', 'Image')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'http://127.0.0.1:8317/_oide/health', 'GET', 'Fetch')).toEqual({ kind: 'block' });
    expect(routeRequest('a1', hosts, 'not a url', 'GET', 'Image')).toEqual({ kind: 'block' });
  });
});

describe('designPageUrl', () => {
  it('maps an artifact page onto the design origin, and nothing else', () => {
    expect(designPageUrl('oide-artifact://a1/index.html')).toBe(`${DESIGN_ORIGIN}/index.html`);
    expect(designPageUrl('oide-artifact://a1/sub/My%20Page.html')).toBe(`${DESIGN_ORIGIN}/sub/My%20Page.html`);
    expect(designPageUrl('https://example.com/index.html')).toBeUndefined();
    expect(designPageUrl('nope')).toBeUndefined();
  });
});

describe('chromiumArgs / chromiumEnv / findChromium', () => {
  it('sends every connection, loopback included, to a dead proxy but the allowed hosts', () => {
    const args = chromiumArgs({ profileDir: '/tmp/p', hosts: ['b.example.com', 'a.example.com', 'bad host;x', 'a.example.com'], noSandbox: false });
    expect(args).toContain('--proxy-server=http://127.0.0.1:9');
    expect(args).toContain('--proxy-bypass-list=<-loopback>;a.example.com;b.example.com');
    // The name with `force-` alone does nothing in Chrome 159.
    expect(args).toContain('--webrtc-ip-handling-policy=disable_non_proxied_udp');
    expect(args).toContain('--remote-debugging-pipe');
    expect(args).toContain('--user-data-dir=/tmp/p');
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false);
    expect(args).not.toContain('--no-sandbox');
    expect(chromiumArgs({ profileDir: '/p', hosts: [], noSandbox: true })).toContain('--no-sandbox');
  });
  it('passes only allow-listed environment variables', () => {
    expect(chromiumEnv({ HOME: '/home/node', LANG: 'C.UTF-8', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 't', PATH: '/usr/bin' })).toEqual({ HOME: '/home/node', LANG: 'C.UTF-8' });
  });
  it('finds Chromium from OIDE_WEB_CHROMIUM or the usual paths', () => {
    const has = (...paths: string[]) => (p: string) => paths.includes(p);
    expect(findChromium('off', 'linux', has('/usr/bin/chromium'))).toBeUndefined();
    expect(findChromium(' OFF ', 'linux', has('/usr/bin/chromium'))).toBeUndefined();
    expect(findChromium(undefined, 'linux', has('/usr/bin/google-chrome', '/usr/bin/chromium'))).toBe('/usr/bin/chromium');
    expect(findChromium(undefined, 'linux', has())).toBeUndefined();
    expect(findChromium('/opt/chrome/chrome', 'linux', has('/opt/chrome/chrome'))).toBe('/opt/chrome/chrome');
    expect(() => findChromium('chromium', 'linux', has())).toThrow(/absolute path/);
    expect(() => findChromium('/opt/none', 'linux', has())).toThrow(/no file/);
  });
});

describe('createDesignRenderer', () => {
  it('refuses anything that is not an artifact page, and a page that is not a file of the design, before starting Chromium', async () => {
    let launched = 0;
    const render = createDesignRenderer({
      chromiumPath: '/none',
      noSandbox: false,
      resolve: async () => null,
      csp: () => artifactCsp(),
      hosts: () => [],
      log: silent,
      launch: async () => {
        launched++;
        throw new Error('not here');
      },
    });
    expect(await render({ url: 'https://example.com/', width: 400, height: 300, fullPage: false, as: 'png', scale: 1 })).toMatchObject({ ok: false, reason: 'refused' });
    expect(await render({ url: 'oide-artifact://a1/missing.html', width: 400, height: 300, fullPage: false, as: 'png', scale: 1 })).toMatchObject({ ok: false, reason: 'error', message: expect.stringMatching(/not a file of the design/) });
    expect(launched).toBe(0);
  });
});

describe('a Chromium that exits at start', () => {
  /** What Chromium 1xx writes on Ubuntu 24.04 (and in node:24-bookworm as non-root) without user namespaces. */
  const NO_SANDBOX =
    '[1208/120000.000000:FATAL:zygote_host_impl_linux.cc(130)] No usable sandbox! If you are running on Ubuntu 23.10+ or another Linux distro that has disabled unprivileged user namespaces with AppArmor, see https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md.\n';

  /** A launcher whose Chromium writes `stderr` (in two chunks, split mid-line) and exits. */
  const dying = (stderr: string): typeof launchChromium => async (o) => {
    const cdp = new CdpPipe(new PassThrough(), new PassThrough());
    const half = Math.floor(stderr.length / 2);
    o.onStderr?.(stderr.slice(0, half));
    o.onStderr?.(stderr.slice(half));
    cdp.close(new CdpError('Chromium closed the connection.'));
    return { cdp, exited: Promise.resolve(), dispose: async () => undefined };
  };
  const render = (launch: typeof launchChromium, warnings: unknown[][] = []) =>
    createDesignRenderer({
      chromiumPath: '/usr/bin/chromium',
      noSandbox: false,
      resolve: async () => ({ body: '<p>hi</p>', mime: 'text/html' }),
      csp: () => artifactCsp(),
      hosts: () => [],
      log: { ...silent, warn: (...a: unknown[]) => void warnings.push(a) },
      launch,
    })({ url: 'oide-artifact://a1/index.html', width: 400, height: 300, fullPage: false, as: 'png', scale: 1 });

  it('says the sandbox is unusable and names OIDE_WEB_CHROMIUM_SANDBOX, in the outcome and the log', async () => {
    const warnings: unknown[][] = [];
    const out = await render(dying(NO_SANDBOX), warnings);
    expect(out).toEqual({ ok: false, reason: 'error', message: SANDBOX_UNUSABLE_MESSAGE });
    expect(SANDBOX_UNUSABLE_MESSAGE).toMatch(/OIDE_WEB_CHROMIUM_SANDBOX=off/);
    expect(SANDBOX_UNUSABLE_MESSAGE).toMatch(/AppArmor/);
    expect(warnings.map((w) => String(w[0])).join('\n')).toMatch(/no usable sandbox.*OIDE_WEB_CHROMIUM_SANDBOX=off/);
  });

  it('keeps the general message when Chromium died for another reason', async () => {
    const out = await render(dying('[1208/120000.000000:ERROR:something_else.cc(1)] Out of memory\n'));
    expect(out).toMatchObject({ ok: false, reason: 'error' });
    expect(out.ok ? '' : out.message).not.toBe(SANDBOX_UNUSABLE_MESSAGE);
  });

  it('recognises the sandbox lines Chromium writes', () => {
    expect(chromiumSandboxUnusable(NO_SANDBOX)).toBe(true);
    expect(chromiumSandboxUnusable('[0:ERROR:zygote_host_impl_linux.cc(100)] Running as root without --no-sandbox is not supported. See https://crbug.com/638180.')).toBe(true);
    expect(chromiumSandboxUnusable('DevTools listening on pipe')).toBe(false);
  });
});

describe('the time limits: one for Chromium to start, one for the design', () => {
  afterEach(() => void vi.useRealTimers());

  /** A launcher whose Chromium answers its first command after `startMs`; the page loads only if `loads`. */
  const slow = (startMs: number, loads: boolean): typeof launchChromium => async () => {
    const toChromium = new PassThrough();
    const fromChromium = new PassThrough();
    const cdp = new CdpPipe(toChromium, fromChromium);
    const say = (m: unknown) => void fromChromium.write(`${JSON.stringify(m)} `);
    const results: Record<string, unknown> = {
      'Target.createTarget': { targetId: 't1' },
      'Target.attachToTarget': { sessionId: 's1' },
      'Page.captureScreenshot': { data: Buffer.from('png').toString('base64') },
    };
    let first = true;
    toChromium.setEncoding('utf8');
    toChromium.on('data', (chunk: string) => {
      for (const raw of chunk.split(' ').filter(Boolean)) {
        const { id, method } = JSON.parse(raw) as { id: number; method: string };
        const answer = () => {
          say({ id, result: results[method] ?? {} });
          if (method === 'Page.navigate' && loads) say({ method: 'Page.loadEventFired', params: {}, sessionId: 's1' });
        };
        if (first) setTimeout(answer, startMs);
        else answer();
        first = false;
      }
    });
    return { cdp, exited: new Promise(() => undefined), dispose: async () => cdp.close(new CdpError('Chromium was closed.')) };
  };
  const render = (launch: typeof launchChromium) =>
    createDesignRenderer({
      chromiumPath: '/usr/bin/chromium',
      noSandbox: false,
      resolve: async () => ({ body: '<p>hi</p>', mime: 'text/html' }),
      csp: () => artifactCsp(),
      hosts: () => [],
      log: silent,
      launch,
    })({ url: 'oide-artifact://a1/index.html', width: 400, height: 300, fullPage: false, as: 'png', scale: 1 });

  it('a cold start of 40 s does not use up the time of the design', async () => {
    vi.useFakeTimers();
    const out = render(slow(40_000, true));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(await out).toEqual({ ok: true, data: Buffer.from('png') });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a Chromium that does not start in 60 s is named as the reason, and no timer is left', async () => {
    vi.useFakeTimers();
    const out = render(slow(3_600_000, true));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await out).toEqual({ ok: false, reason: 'timeout', message: "The server's Chromium did not start within 60 seconds." });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1); // only the fake Chromium's own, still to answer
  });

  it('a design that never loads is still cut off 30 s after Chromium started', async () => {
    vi.useFakeTimers();
    let settled = false;
    const out = render(slow(10_000, false)).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(39_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await out).toEqual({ ok: false, reason: 'timeout', message: 'The design did not load and render within 30 seconds.' });
  });
});

/* ------------------------------------------------------------------ with a real Chromium (skipped without one) */

const chromium = (() => {
  try {
    return findChromium(process.env.OIDE_TEST_CHROMIUM, process.platform);
  } catch {
    return undefined;
  }
})();

/**
 * Chromium's sandbox needs unprivileged user namespaces: as root it refuses to run sandboxed, and
 * Ubuntu 23.10+ (GitHub's ubuntu-latest included) restricts them through AppArmor for any binary
 * without its own profile ("No usable sandbox!"). There the test runs it as the Docker image does
 * (`OIDE_WEB_CHROMIUM_SANDBOX=off`); what is checked here is the request routing and the dead proxy.
 */
const noSandbox = (() => {
  if (process.platform !== 'linux') return false;
  if (process.getuid?.() === 0) return true;
  try {
    return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1';
  } catch {
    return false;
  }
})();

/** Width and height from a PNG's IHDR. */
function pngSize(png: Buffer): { width: number; height: number } {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe.skipIf(!chromium)('createDesignRenderer with Chromium', () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  /** A design: a page, its stylesheet (root-relative) and a script that tries to reach `probe`. */
  function files(probe: string, tall = 0): Record<string, ResolvedFile> {
    return {
      'oide-artifact://d1/index.html': {
        mime: 'text/html; charset=utf-8',
        body: `<!doctype html><html><head><link rel="stylesheet" href="/site.css"></head><body><h1 id="t">Hello</h1><div style="height:${tall}px"></div>
<script>document.getElementById('t').textContent = 'Rendered'; fetch('/from-script.txt').catch(function () {}); fetch(${JSON.stringify(probe)}).catch(function () {}); var i = new Image(); i.src = ${JSON.stringify(`${probe}/img`)};</script></body></html>`,
      },
      'oide-artifact://d1/site.css': { mime: 'text/css; charset=utf-8', body: 'html,body{margin:0;background:#7aa2f7}' },
    };
  }

  async function probeServer(): Promise<{ url: string; hits: string[] }> {
    const hits: string[] = [];
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('ok');
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}/probe`, hits };
  }

  /** What the renderer logged (warnings, Chromium's stderr): shown when a render fails. */
  let logged: string[] = [];
  const show = (out: unknown) => [JSON.stringify(out), ...logged].join('\n').slice(-4000);
  const recording = {
    ...silent,
    debug: (...a: unknown[]) => void logged.push(a.map(String).join(' ')),
    warn: (...a: unknown[]) => void logged.push(a.map((x) => (x instanceof Error ? (x.stack ?? x.message) : String(x))).join(' ')),
  };

  function renderer(map: Record<string, ResolvedFile>, requested: string[], csp = artifactCsp()) {
    logged = [];
    return createDesignRenderer({
      chromiumPath: chromium!,
      noSandbox,
      resolve: async (url) => {
        requested.push(url);
        return map[url] ?? null;
      },
      csp: () => csp,
      hosts: () => [],
      log: recording,
    });
  }

  it('renders a PNG at the asked size from the artifact, and the page reaches nothing on loopback even when its CSP would let it', async () => {
    const probe = await probeServer();
    const requested: string[] = [];
    // A CSP that allows everything, so the request routing, the dead proxy (both checked above) and
    // Chromium's own local-network rules are what stand in the way.
    const out = await renderer(files(probe.url), requested, "sandbox allow-scripts; default-src * 'unsafe-inline'")({ url: 'oide-artifact://d1/index.html', width: 640, height: 400, fullPage: false, as: 'png', scale: 1 });
    expect(out.ok, show(out)).toBe(true);
    if (!out.ok) return;
    expect(pngSize(out.data)).toEqual({ width: 640, height: 400 });
    // PNG at 2×: twice the pixels on each side, the same layout.
    const x2 = await renderer(files(probe.url), [])({ url: 'oide-artifact://d1/index.html', width: 640, height: 400, fullPage: false, as: 'png', scale: 2 });
    expect(x2.ok, show(x2)).toBe(true);
    if (x2.ok) expect(pngSize(x2.data)).toEqual({ width: 1280, height: 800 });
    expect(requested).toContain('oide-artifact://d1/site.css');
    // The page's script ran (it asked the design origin for a file), and its loopback requests went nowhere.
    expect(requested).toContain('oide-artifact://d1/from-script.txt');
    expect(probe.hits).toEqual([]);
  }, 60_000);

  it('grows a full-page PNG to the page height, and prints a PDF', async () => {
    const probe = await probeServer();
    const render = renderer(files(probe.url, 1500), []);
    const full = await render({ url: 'oide-artifact://d1/index.html', width: 500, height: 300, fullPage: true, as: 'png', scale: 1 });
    expect(full.ok, show(full)).toBe(true);
    if (full.ok) {
      const { width, height } = pngSize(full.data);
      expect(width).toBe(500);
      expect(height).toBeGreaterThan(1500);
    }
    const pdf = await render({ url: 'oide-artifact://d1/index.html', width: 500, height: 300, fullPage: true, as: 'pdf', scale: 1 });
    expect(pdf.ok, show(pdf)).toBe(true);
    if (pdf.ok) expect(pdf.data.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(probe.hits).toEqual([]);
  }, 90_000);

  it('a design that opens a WebRTC connection sends nothing past the dead proxy', async () => {
    const site = await startTestSite((_host, _path, res) => void res.end());
    try {
      const requested: string[] = [];
      let tried = () => {};
      const hadTime = new Promise<void>((r) => (tried = r));
      logged = [];
      const render = createDesignRenderer({
        chromiumPath: chromium!,
        noSandbox,
        resolve: async (url) => {
          requested.push(url);
          if (url === 'oide-artifact://d1/index.html') {
            return {
              mime: 'text/html; charset=utf-8',
              // The script asks for tried.png once WebRTC has given up or had 3 s to send. If it never does, the render times out.
              body: `<!doctype html><html><body><h1>Hello</h1>
<script>
const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${site.probe.udp}' }] });
const gathered = new Promise((r) => { pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') r(); }; });
pc.createDataChannel('x');
pc.createOffer().then((d) => pc.setLocalDescription(d)).then(() => Promise.race([gathered, new Promise((r) => setTimeout(r, 3000))])).then(() => { new Image().src = '/tried.png'; });
</script><img src="/last.png"></body></html>`,
            };
          }
          if (url === 'oide-artifact://d1/tried.png') tried();
          // Held back, so the page has not loaded, and the render does not end, before the script is done.
          if (url === 'oide-artifact://d1/last.png') await hadTime;
          return null;
        },
        csp: () => artifactCsp(),
        hosts: () => [],
        log: recording,
      });
      const out = await render({ url: 'oide-artifact://d1/index.html', width: 400, height: 300, fullPage: false, as: 'png', scale: 1 });
      expect(out.ok, show(out)).toBe(true);
      expect(requested).toContain('oide-artifact://d1/last.png');
      expect(requested).toContain('oide-artifact://d1/tried.png');
      expect(site.leaks).toEqual([]);
    } finally {
      await site.close();
    }
  }, 60_000);
});
