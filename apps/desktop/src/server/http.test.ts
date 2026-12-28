import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IPC_EVENT_CHANNEL, type ArtifactMeta } from '@oide/protocol';
import { openDatabase, VaultStore, type ArtifactStore, type Database } from '@oide/store';
import { registerVaultHandlers } from '../main/handlers/vault.js';
import { createEmitter } from '../main/ipc/emit.js';
import { IpcRouter, type InvokeMeta } from '../main/ipc/router.js';
import type { Services } from '../main/services/index.js';
import { VaultAccess } from '../main/services/vault/access.js';
import { VaultAsks } from '../main/services/vault/ask.js';
import { VaultEntries } from '../main/services/vault/entries.js';
import { VaultPerson } from '../main/services/vault/person.js';
import { VAULT_WAIT, VaultService } from '../main/services/vault/vault.js';
import { appCsp, createWebServer, frameCsp, isSameOrigin, isSecure, webFrameUrl, webIndexHtml, webOutput, type WebServer } from './http.js';

const TOKEN = 'test-token-0123456789';
const INDEX = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="x" /><title>t</title></head><body>app</body></html>';
const silent = { debug() {}, warn() {}, error() {}, info() {} };

let dir: string;
let web: WebServer | null = null;
let base = '';
let port = 0;

function makeRouter(): IpcRouter {
  const router = new IpcRouter();
  router.register('app.info', () => ({ version: '1.2.3', platform: 'linux', userData: '/data' }));
  router.register('artifacts.previewUrl', () => ({ url: 'oide-artifact://abc/index.html' }));
  return router;
}

async function start(extra: { router?: IpcRouter; onTab?: (id: string, connected: boolean) => void; allowedHosts?: string[] | null; artifacts?: () => ArtifactStore; artifactCsp?: (id: string) => string } = {}): Promise<void> {
  web = createWebServer({
    router: extra.router ?? makeRouter(),
    ...(extra.onTab ? { onTab: extra.onTab } : {}),
    rendererDir: join(dir, 'renderer'),
    runtimeFile: join(dir, 'missing-runtime.js'),
    artifacts:
      extra.artifacts ??
      (() => {
        throw new Error('artifacts not used');
      }),
    ...(extra.artifactCsp ? { artifactCsp: extra.artifactCsp } : {}),
    extensionUi: () => undefined,
    openDialogs: () => [],
    platform: 'linux',
    allowedHosts: extra.allowedHosts ?? null,
    log: silent,
    token: TOKEN,
    frameKey: 'FK',
  });
  await new Promise<void>((ok) => web!.server.listen(0, '127.0.0.1', ok));
  port = (web.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oide-http-test-'));
  mkdirSync(join(dir, 'renderer', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'renderer', 'index.html'), INDEX);
  writeFileSync(join(dir, 'renderer', 'assets', 'a.js'), 'console.log(1);');
  writeFileSync(join(dir, 'renderer', 'robots.txt'), 'x');
  writeFileSync(join(dir, 'renderer', '.secret'), 'hidden');
  writeFileSync(join(dir, 'secret'), 'outside');
});

afterEach(async () => {
  const w = web;
  web = null;
  if (w) {
    w.closeClients();
    w.server.closeAllConnections();
    await new Promise<void>((ok) => w.server.close(() => ok()));
  }
  rmSync(dir, { recursive: true, force: true });
});

interface Raw {
  status: number;
  headers: IncomingMessage['headers'];
  body: string;
}

/** A request with full control over the headers (fetch forbids Host, Origin and sec-fetch-*). */
function raw(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Raw> {
  return new Promise((ok, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', fail);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const invokeHeaders = (extra: Record<string, string> = {}) => ({ 'content-type': 'application/json', 'x-oide-token': TOKEN, ...extra });
const call = (command: string, input: unknown = null, headers: Record<string, string> = invokeHeaders()) => raw('POST', '/_oide/invoke', headers, JSON.stringify({ command, input }));

describe('web server: app page', () => {
  it('serves index.html with the token marker, no CSP meta and the web CSP header', async () => {
    await start();
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`<meta name="oide-web" content="${TOKEN}" data-platform="linux" />`);
    expect(html).not.toContain('Content-Security-Policy');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toBe(appCsp());
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('web server: the web app', () => {
  it('links the manifest from the page and serves it with its icons', async () => {
    await start();
    expect(await (await fetch(`${base}/`)).text()).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />');
    const res = await fetch(`${base}/manifest.webmanifest`);
    expect(res.headers.get('content-type')).toContain('application/manifest+json');
    const manifest = (await res.json()) as { display: string; icons: Array<{ src: string }> };
    expect(manifest.display).toBe('standalone');
    for (const { src } of manifest.icons) {
      const icon = await fetch(`${base}${src}`);
      expect(icon.headers.get('content-type'), src).toBe('image/png');
      expect(Buffer.from(await icon.arrayBuffer()).subarray(1, 4).toString(), src).toBe('PNG');
    }
  });

  it('serves the service worker with a policy of its own, checked again each time', async () => {
    await start();
    const res = await fetch(`${base}/push-worker.js`);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; img-src 'self'");
    expect(await res.text()).toContain('notificationclick');
  });
});

describe('web server: /_oide/invoke', () => {
  it('rejects a missing or wrong token with 403', async () => {
    await start();
    expect((await call('app.info', null, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await call('app.info', null, invokeHeaders({ 'x-oide-token': 'wrong' }))).status).toBe(403);
    expect((await call('app.info', null, invokeHeaders({ 'x-oide-token': `${TOKEN}x` }))).status).toBe(403);
  });

  it('rejects a cross-site Origin and cross-site fetch metadata with 403', async () => {
    await start();
    expect((await call('app.info', null, invokeHeaders({ origin: 'http://evil.example' }))).status).toBe(403);
    expect((await call('app.info', null, invokeHeaders({ 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await call('app.info', null, invokeHeaders({ 'sec-fetch-site': 'same-site' }))).status).toBe(403);
  });

  it('accepts a same-origin Origin and same-origin fetch metadata', async () => {
    await start();
    const res = await call('app.info', null, invokeHeaders({ origin: base, 'sec-fetch-site': 'same-origin' }));
    expect(res.status).toBe(200);
  });

  it('rejects other methods with 405 and non-JSON content with 415', async () => {
    await start();
    expect((await raw('GET', '/_oide/invoke', { 'x-oide-token': TOKEN })).status).toBe(405);
    expect((await call('app.info', null, invokeHeaders({ 'content-type': 'text/plain' }))).status).toBe(415);
  });

  it('answers 400 for malformed JSON', async () => {
    await start();
    const res = await raw('POST', '/_oide/invoke', invokeHeaders(), '{nope');
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  });

  it('returns { ok: true, value } for a valid call (fetch)', async () => {
    await start();
    const res = await fetch(`${base}/_oide/invoke`, {
      method: 'POST',
      headers: invokeHeaders(),
      body: JSON.stringify({ command: 'app.info', input: null }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, value: { version: '1.2.3', platform: 'linux', userData: '/data' } });
  });

  it('rewrites the artifact preview URL to a /_frame path', async () => {
    await start();
    const res = await call('artifacts.previewUrl', { id: 'abc' });
    expect(JSON.parse(res.body)).toEqual({ ok: true, value: { url: '/_frame/FK/artifact/abc/index.html' } });
  });

  it('answers ok:false not_implemented for an unknown or unregistered command', async () => {
    await start();
    expect(JSON.parse((await call('nope.nothing')).body)).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
    expect(JSON.parse((await call('git.worktrees', { projectId: 'p' })).body)).toMatchObject({ ok: false, error: { code: 'not_implemented' } });
  });
});

describe('web server: Host allow-list', () => {
  it('answers 421 for another Host but keeps /_oide/health open', async () => {
    await start({ allowedHosts: ['good.example'] });
    expect((await raw('GET', '/', { host: 'evil.example' })).status).toBe(421);
    expect((await raw('GET', '/', { host: 'good.example' })).status).toBe(200);
    expect((await call('app.info', null, invokeHeaders({ host: 'evil.example' }))).status).toBe(421);
    const health = await raw('GET', '/_oide/health', { host: 'evil.example' });
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true });
  });

  it('never trusts X-Forwarded-Host', async () => {
    await start({ allowedHosts: ['good.example'] });
    expect((await raw('GET', '/', { host: 'evil.example', 'x-forwarded-host': 'good.example' })).status).toBe(421);
  });
});

describe('web server: static files', () => {
  it('refuses traversal, encoded traversal and dot files', async () => {
    await start();
    for (const path of ['/..%2fsecret', '/%2e%2e/secret', '/%2e%2e%2fsecret', '/../secret', '/assets/..%2f..%2fsecret', '/.secret', '/assets/%2e%2e/%2esecret', '/..%5csecret', '/%00', '/%E0%A4%A']) {
      const res = await raw('GET', path);
      expect(res.status, path).toBe(404);
      expect(res.body, path).not.toContain('outside');
      expect(res.body, path).not.toContain('hidden');
    }
  });

  it('refuses frame paths without this run\'s frame key (before any artifact or extension lookup)', async () => {
    await start();
    for (const path of ['/_frame/artifact/a/index.html', '/_frame/WRONG/artifact/a/index.html', '/_frame/WRONG/ext/e/p.html', '/_frame/FK/other/x', '/_frame/']) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
    // With the key, the extension resolver is asked (and finds nothing here).
    expect((await fetch(`${base}/_frame/FK/ext/e/p.html`)).status).toBe(404);
  });

  it("serves an artifact page with that artifact's CSP (the hosts the user allowed, ADR 0032) and the network reporter", async () => {
    const art = join(dir, 'art');
    mkdirSync(art);
    writeFileSync(join(art, 'index.html'), '<html><head></head><body>hi</body></html>');
    const meta: ArtifactMeta = { id: 'abc', slug: 'abc', title: 'abc', kind: 'design', location: 'app-data', version: 1, entry: 'index.html', createdAt: 1, updatedAt: 1 };
    const store = { metaOf: () => meta, dirOf: () => art } as unknown as ArtifactStore;
    const asked: string[] = [];
    const artifactCsp = (id: string) => {
      asked.push(id);
      return "default-src 'none'; img-src https://img.example.com";
    };
    await start({ artifacts: () => store, artifactCsp });
    const res = await fetch(`${base}/_frame/FK/artifact/abc/index.html`);
    expect(res.status).toBe(200);
    expect(asked).toEqual(['abc']);
    expect(res.headers.get('content-security-policy')).toContain('img-src https://img.example.com');
    expect(res.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts; /);
    // The network reporter right after <head> (which carries its source map, ADR 0046).
    expect(await res.text()).toContain('<head data-oide-src="index.html:6"><script src="/__oide/net.js"></script>');
    const js = await fetch(`${base}/__oide/net.js`);
    expect(js.status).toBe(200);
    expect(await js.text()).toContain('oide-blocked-host');
  });

  it('serves hashed assets with an immutable cache header and the right type', async () => {
    await start();
    const res = await fetch(`${base}/assets/a.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(await res.text()).toBe('console.log(1);');
  });

  it('serves other files with no-cache and 404s on missing files and folders', async () => {
    await start();
    const res = await fetch(`${base}/robots.txt`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect((await fetch(`${base}/nothing.js`)).status).toBe(404);
    expect((await fetch(`${base}/assets`)).status).toBe(404);
  });

  it('answers 405 for non-GET methods outside /_oide/invoke', async () => {
    await start();
    expect((await raw('POST', '/assets/a.js', {}, 'x')).status).toBe(405);
  });
});

describe('web server: /_oide/events', () => {
  it('refuses a missing or wrong token and a cross-site origin', async () => {
    await start();
    expect((await fetch(`${base}/_oide/events`)).status).toBe(403);
    expect((await fetch(`${base}/_oide/events?token=nope`)).status).toBe(403);
    expect((await raw('GET', `/_oide/events?token=${TOKEN}`, { origin: 'http://evil.example' })).status).toBe(403);
    expect(web!.clientCount()).toBe(0);
  });

  it('streams a hello event and then events sent through a target', async () => {
    await start();
    const ac = new AbortController();
    const res = await fetch(`${base}/_oide/events?token=${TOKEN}`, { signal: ac.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended before ${needle}: ${text}`);
        text += decoder.decode(value, { stream: true });
      }
    };
    try {
      await readUntil('event: hello');
      await readUntil('\n\n', );
      expect(text).toMatch(/event: hello\ndata: \{"instance":"[0-9a-f]+","dialogs":\[\]\}\n\n/);
      expect(web!.clientCount()).toBe(1);

      const [target] = web!.targets();
      expect(target).toBeDefined();
      expect(target!.isDestroyed()).toBe(false);
      target!.send(IPC_EVENT_CHANNEL, { event: 'web.openUrl', payload: { url: 'https://example.com/' } });
      await readUntil('web.openUrl');
      const data = text.split('\n\n').find((chunk) => chunk.includes('web.openUrl'))!;
      expect(data.startsWith('data: ')).toBe(true);
      expect(JSON.parse(data.slice('data: '.length))).toEqual({ event: 'web.openUrl', payload: { url: 'https://example.com/' } });

      // Other channels are never forwarded.
      target!.send('some-other-channel', { event: 'x', payload: 1 });
    } finally {
      ac.abort();
      await reader.cancel().catch(() => undefined);
    }
    await expect.poll(() => web!.clientCount()).toBe(0);
  });
});

describe('web server: browser tabs', () => {
  const TAB_A = 'tab-aaaaaaaa';
  const TAB_B = 'tab-bbbbbbbb';

  /** A connected tab: the urls of the `web.openUrl` events it received, and how to close it. */
  async function connect(query: string): Promise<{ urls: string[]; close: () => Promise<void> }> {
    const before = web!.clientCount();
    const ac = new AbortController();
    const res = await fetch(`${base}/_oide/events?token=${TOKEN}${query}`, { signal: ac.signal });
    expect(res.status).toBe(200);
    const urls: string[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      let text = '';
      for await (const chunk of res.body!) {
        text += decoder.decode(chunk as Uint8Array, { stream: true });
        const parts = text.split('\n\n');
        text = parts.pop()!;
        for (const p of parts) if (p.startsWith('data: ')) urls.push((JSON.parse(p.slice(6)) as { payload: { url: string } }).payload.url);
      }
    })().catch(() => undefined);
    await expect.poll(() => web!.clientCount()).toBe(before + 1);
    return {
      urls,
      close: async () => {
        const open = web!.clientCount();
        ac.abort();
        await expect.poll(() => web!.clientCount()).toBe(open - 1);
      },
    };
  }

  const used = (tab?: string, headers: Record<string, string> = {}) => raw('POST', '/_oide/tab', { 'x-oide-token': TOKEN, ...(tab === undefined ? {} : { 'x-oide-tab': tab }), ...headers });
  /** The server's two emitters, as server/index.ts builds them. */
  const emitters = () => {
    const emit = createEmitter(() => web!.targets());
    const emitActive = createEmitter(() => [web!.activeTarget()].filter((t) => t !== null));
    return {
      all: (n: string) => emit('web.openUrl', { url: `https://example.com/${n}` }),
      active: (n: string) => emitActive('web.openUrl', { url: `https://example.com/${n}` }),
    };
  };
  const names = (t: { urls: string[] }) => t.urls.map((u) => u.split('/').pop());

  it('sends an active-only event to the tab used last, then to the other one, then to nobody', async () => {
    await start();
    const send = emitters();
    expect(send.active('early')).toBe(false);
    const a = await connect(`&tab=${TAB_A}`);
    const b = await connect(`&tab=${TAB_B}`);
    expect((await used(TAB_B)).status).toBe(204);
    expect((await used(TAB_A)).status).toBe(204);

    expect(send.active('one')).toBe(true);
    // Ordinary events still reach every tab (and show here that `one` did not reach b).
    expect(send.all('two')).toBe(true);
    await expect.poll(() => names(a)).toEqual(['one', 'two']);
    await expect.poll(() => names(b)).toEqual(['two']);

    await a.close();
    expect(send.active('three')).toBe(true);
    await expect.poll(() => names(b)).toEqual(['two', 'three']);

    await b.close();
    expect(web!.activeTarget()).toBeNull();
    expect(send.active('four')).toBe(false);
  });

  it('hands out the tab used last as one object that says when it is gone, for what stays with one tab', async () => {
    await start();
    const a = await connect(`&tab=${TAB_A}`);
    const b = await connect(`&tab=${TAB_B}`);
    await used(TAB_A);
    const held = web!.activeTab()!;
    expect(held.id).toBe(TAB_A);
    expect(web!.activeTab()).toBe(held);
    const gone: string[] = [];
    held.onGone(() => gone.push('closed'));
    held.onGone(() => gone.push('unsubscribed'))();

    // Another tab is used: what was held still reaches the first one, and only that one.
    await used(TAB_B);
    expect(web!.activeTab()).not.toBe(held);
    expect(held.emit('web.openUrl', { url: 'https://example.com/held' })).toBe(true);
    await expect.poll(() => names(a)).toEqual(['held']);
    expect(gone).toEqual([]);

    await a.close();
    await expect.poll(() => gone).toEqual(['closed']);
    expect(held.emit('web.openUrl', { url: 'https://example.com/late' })).toBe(false);
    // The same page back on a new stream is a new tab.
    const again = await connect(`&tab=${TAB_A}`);
    await used(TAB_A);
    expect(web!.activeTab()).not.toBe(held);
    await again.close();
    await b.close();
    expect(web!.activeTab()).toBeNull();
  });

  it('a tab that reconnects with the same id keeps its place', async () => {
    await start();
    const send = emitters();
    const b = await connect(`&tab=${TAB_B}`);
    const a = await connect(`&tab=${TAB_A}`);
    await used(TAB_B);
    await used(TAB_A);
    await a.close();
    const again = await connect(`&tab=${TAB_A}`);
    send.active('back');
    await expect.poll(() => names(again)).toEqual(['back']);
    // The less recently used one does not move up by reconnecting.
    await b.close();
    const bAgain = await connect(`&tab=${TAB_B}`);
    send.active('still');
    send.all('end');
    await expect.poll(() => names(again)).toEqual(['back', 'still', 'end']);
    await expect.poll(() => names(bAgain)).toEqual(['end']);
  });

  it('handles a missing, malformed or unknown tab id without an error', async () => {
    await start();
    const send = emitters();
    const known = await connect(`&tab=${TAB_A}`);
    await used(TAB_A);
    const bad = ['', '&tab=', '&tab=short', `&tab=${'x'.repeat(65)}`, '&tab=has%20space%0Aand%3Cb%3E'];
    const others: Array<Awaited<ReturnType<typeof connect>>> = [];
    for (const q of bad) others.push(await connect(q));
    for (const id of [undefined, '', 'short', 'x'.repeat(65), 'has space <b>', 'unknown-tab-1']) expect((await used(id)).status, String(id)).toBe(204);

    send.active('known');
    send.all('all');
    await expect.poll(() => names(known)).toEqual(['known', 'all']);
    for (const o of others) await expect.poll(() => names(o)).toEqual(['all']);
    // A tab without an id is still a window: it gets the event when no other is left.
    await known.close();
    expect(send.active('left')).toBe(true);
    await expect.poll(() => names(others.at(-1)!)).toEqual(['all', 'left']);
  });

  it('takes a use only as a same-origin POST with the token', async () => {
    await start();
    expect((await used(TAB_A, { 'x-oide-token': 'wrong' })).status).toBe(403);
    expect((await used(TAB_A, { origin: 'http://evil.example' })).status).toBe(403);
    expect((await raw('GET', '/_oide/tab', { 'x-oide-token': TOKEN, 'x-oide-tab': TAB_A })).status).toBe(405);
  });
});

describe('web server: the Vault', () => {
  const PASS = 'correct horse battery staple';
  const TAB_A = 'tab-aaaaaaaa';
  const TAB_B = 'tab-bbbbbbbb';
  const HTTPS = { host: 'oide.example.com', 'x-forwarded-proto': 'https' };
  const HTTP = { host: 'oide.example.com', 'x-forwarded-proto': 'http' };
  let d: Database;
  afterEach(() => d.close());

  /** The real vault commands, and `app.info` standing for a later command that needs the person. */
  async function vaultServer() {
    d = openDatabase(':memory:');
    const clock = { now: 1_800_000_000_000 };
    const now = () => clock.now;
    const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 }, now });
    const vault = new VaultService({ store, enabled: true, changed: () => {}, log: silent, now });
    const person = new VaultPerson({ vault, web: true, now });
    const router = makeRouter();
    const entries = new VaultEntries({ store, vault, person, changed: () => {} });
    const access = new VaultAccess({
      store,
      vault,
      person,
      agent: () => ({ title: 'Agent', live: true, spec: { projectId: 'p1' } }),
      projectName: () => 'Project',
      scheduleName: () => undefined,
      changed: () => {},
      log: silent,
      now,
    });
    const asks = new VaultAsks({ store, vault, access, agent: () => undefined, setWait: () => {}, wake: () => undefined, log: silent, now });
    registerVaultHandlers(router, { vault, vaultPerson: person, vaultEntries: entries, vaultAccess: access, vaultAsks: asks } as unknown as Services);
    const metas: InvokeMeta[] = [];
    router.override('app.info', async (_input, meta) => {
      metas.push(meta);
      await person.requirePerson(meta, 'approve');
      return { version: '1.2.3', platform: 'linux', userData: '/data' };
    });
    await start({ router, onTab: (id, connected) => person.tab(id, connected) });
    await vault.create(PASS);
    const send = async (command: string, input: unknown, headers: Record<string, string>) => JSON.parse((await call(command, input, invokeHeaders(headers))).body) as { ok: boolean; value?: unknown; error?: { code: string } };
    const approve = async (tab: string, proof?: string) => {
      const r = await send('app.info', null, { ...HTTPS, 'x-oide-tab': tab, ...(proof ? { 'x-oide-vault-proof': proof } : {}) });
      return r.ok ? 'yes' : r.error!.code;
    };
    return { clock, vault, entries, access, metas, send, approve };
  }

  /** A tab's event stream, and how to end it. */
  async function connect(tab: string): Promise<() => Promise<void>> {
    const open = web!.clientCount();
    const ac = new AbortController();
    await fetch(`${base}/_oide/events?token=${TOKEN}&tab=${tab}`, { signal: ac.signal });
    await expect.poll(() => web!.clientCount()).toBe(open + 1);
    return async () => {
      ac.abort();
      await expect.poll(() => web!.clientCount()).toBe(open);
    };
  }

  it('is refused over plain HTTP: the passphrase is not checked and does not count as a try', async () => {
    const t = await vaultServer();
    t.vault.lock();
    for (const headers of [HTTP, { host: 'oide.example.com' }]) {
      for (let i = 0; i <= VAULT_WAIT.freeTries; i++) expect(await t.send('vault.unlock', { passphrase: 'wrong' }, headers)).toMatchObject({ ok: false, error: { code: 'insecure' } });
      expect(await t.send('vault.unlock', { passphrase: PASS }, headers)).toMatchObject({ ok: false, error: { code: 'insecure' } });
      const { value } = await t.send('vault.status', null, headers);
      expect(value).toMatchObject({ state: 'locked', refused: 'insecure' });
      expect(value).not.toHaveProperty('retryAt');
    }
    expect(await t.send('vault.unlock', { passphrase: PASS }, HTTPS)).toMatchObject({ ok: true, value: { state: 'unlocked' } });
    // Also on localhost, behind the proxy (an SSH tunnel) or not.
    const local: Array<Record<string, string>> = [{}, { host: 'localhost:8080', 'x-forwarded-proto': 'http' }];
    for (const headers of local) expect(await t.send('vault.unlock', { passphrase: PASS }, headers)).toMatchObject({ ok: true });
  });

  it("an approval needs the tab's own proof, not older than 12 hours; the session token alone is refused", async () => {
    const t = await vaultServer();
    await connect(TAB_A);
    await connect(TAB_B);
    const { proof } = (await t.send('vault.confirmTab', { passphrase: PASS }, { ...HTTPS, 'x-oide-tab': TAB_A })).value as { proof: string };
    expect(await t.approve(TAB_A)).toBe('needs_proof');
    expect(await t.approve(TAB_B, proof)).toBe('needs_proof');
    expect(await t.approve(TAB_A, proof)).toBe('yes');
    expect(t.metas.at(-1)).toEqual({ senderId: 1, frameUrl: 'oide-web:', secure: true, tab: TAB_A, vaultProof: proof });
    t.clock.now += 12 * 60 * 60_000;
    expect(await t.approve(TAB_A, proof)).toBe('needs_proof');
  });

  it("an agent's request stays open when the answer comes without the tab's proof", async () => {
    const t = await vaultServer();
    await connect(TAB_A);
    await connect(TAB_B);
    const { proof } = (await t.send('vault.confirmTab', { passphrase: PASS }, { ...HTTPS, 'x-oide-tab': TAB_A })).value as { proof: string };
    const entry = t.entries.add({ name: 'Mine', note: '', hosts: ['github.com'], commands: [], value: { kind: 'token', token: 'x' } }).id;
    const ask = () => t.access.request({ agent: 'agt-1', entry, use: { host: 'github.com' }, reason: 'To push' });
    const asked = ask();
    if (asked.state !== 'waiting') throw new Error('It was allowed.');
    const id = asked.request;
    const answer = (decision: string, headers: Record<string, string>) => t.send('vault.answerRequest', { id, decision }, { ...HTTPS, ...headers });
    const noProof: Array<Record<string, string>> = [{}, { 'x-oide-tab': TAB_A }, { 'x-oide-tab': TAB_B, 'x-oide-vault-proof': proof }, { 'x-oide-tab': TAB_A, 'x-oide-vault-proof': `${proof.slice(1)}A` }];
    for (const headers of noProof) for (const decision of ['once', 'session']) expect(await answer(decision, headers)).toMatchObject({ ok: false, error: { code: 'needs_proof' } });
    // The proof is not enough for what lasts, and giving in advance is not easier than answering.
    const full = { ...HTTPS, 'x-oide-tab': TAB_A, 'x-oide-vault-proof': proof };
    expect(await t.send('vault.answerRequest', { id, decision: 'always', to: { kind: 'agent' }, passphrase: 'wrong' }, full)).toMatchObject({ ok: false, error: { code: 'wrong_passphrase' } });
    expect(await t.send('vault.giveAccess', { how: 'session', entry, agent: 'agt-1' }, { ...HTTPS, 'x-oide-tab': TAB_A })).toMatchObject({ ok: false, error: { code: 'needs_proof' } });
    expect(ask()).toEqual(asked);
    expect(await t.send('vault.listRequests', null, full)).toMatchObject({ ok: true, value: [{ id }] });
    expect(await answer('once', full)).toMatchObject({ ok: true });
    expect(ask().state).toBe('allowed');
  });

  it('the proof survives a short reconnect and ends when the tab stays away', async () => {
    const t = await vaultServer();
    const close = await connect(TAB_A);
    const { proof } = (await t.send('vault.confirmTab', { passphrase: PASS }, { ...HTTPS, 'x-oide-tab': TAB_A })).value as { proof: string };
    t.clock.now += 60 * 60_000;
    await close();
    t.clock.now += 30_000;
    const closeAgain = await connect(TAB_A);
    t.clock.now += 60 * 60_000;
    expect(await t.approve(TAB_A, proof)).toBe('yes');
    await closeAgain();
    t.clock.now += 60 * 60_000;
    expect(await t.approve(TAB_A, proof)).toBe('needs_proof');
  });
});

describe('pure exports', () => {
  describe('isSecure', () => {
    const secure = (headers: Record<string, string>) => isSecure({ headers } as unknown as IncomingMessage);

    it('HTTPS in front', () => {
      expect(secure({ host: 'oide.example.com', 'x-forwarded-proto': 'https' })).toBe(true);
      expect(secure({ host: 'oide.example.com', 'x-forwarded-proto': 'HTTPS, https' })).toBe(true);
    });

    it('plain HTTP in front, also at one of two proxies', () => {
      for (const proto of ['http', 'https, http', 'http,https', '', 'https,', 'wss']) expect(secure({ host: 'oide.example.com', 'x-forwarded-proto': proto }), proto).toBe(false);
    });

    it('no header from another machine', () => {
      for (const host of ['my-server:8317', '192.168.1.5:8317', 'localhost.example.com', '127.0.0.1.example.com', '']) expect(secure({ host }), host).toBe(false);
      expect(secure({})).toBe(false);
      // Only what the proxy says of the protocol counts, not another host name the page could name itself.
      expect(secure({ host: 'my-server:8317', 'x-forwarded-host': 'localhost' })).toBe(false);
    });

    it('localhost, also through a tunnel to the proxy', () => {
      for (const host of ['localhost', 'LOCALHOST:8317', '127.0.0.1:8317', '[::1]:8317']) {
        expect(secure({ host }), host).toBe(true);
        expect(secure({ host, 'x-forwarded-proto': 'http' }), host).toBe(true);
      }
    });
  });

  it('webFrameUrl maps desktop frame URLs to /_frame paths', () => {
    expect(webFrameUrl('oide-artifact://abc/index.html', 'K')).toBe('/_frame/K/artifact/abc/index.html');
    expect(webFrameUrl('oide-ext://my-ext/dist/panel.html', 'K')).toBe('/_frame/K/ext/my-ext/dist/panel.html');
    expect(webFrameUrl('https://example.com/', 'K')).toBe('https://example.com/');
    expect(webFrameUrl('', 'K')).toBe('');
  });

  it('webOutput rewrites only the frame-URL commands with a string url', () => {
    expect(webOutput('artifacts.previewUrl', { url: 'oide-artifact://a/b.html' }, 'K')).toEqual({ url: '/_frame/K/artifact/a/b.html' });
    expect(webOutput('extensions.uiUrl', { url: 'oide-ext://e/p.html', extra: 1 }, 'K')).toEqual({ url: '/_frame/K/ext/e/p.html', extra: 1 });
    const other = { url: 'oide-artifact://a/b.html' };
    expect(webOutput('app.info', other, 'K')).toBe(other);
    expect(webOutput(42, other, 'K')).toBe(other);
    expect(webOutput('artifacts.previewUrl', null, 'K')).toBeNull();
    expect(webOutput('artifacts.previewUrl', 'x', 'K')).toBe('x');
    const noUrl = { url: 3 };
    expect(webOutput('artifacts.previewUrl', noUrl, 'K')).toBe(noUrl);
  });

  it('webIndexHtml injects the marker into <head>, drops the CSP meta and escapes values', () => {
    const html = webIndexHtml(INDEX, 'tok', 'darwin');
    expect(html).toContain('<head>\n    <meta name="oide-web" content="tok" data-platform="darwin" />');
    expect(html).not.toMatch(/Content-Security-Policy/i);
    expect(html).toContain('<title>t</title>');
    const escaped = webIndexHtml('<head></head>', 'a"b<c>&', 'x"y');
    expect(escaped).toContain('content="a&#34;b&#60;c&#62;&#38;"');
    expect(escaped).toContain('data-platform="x&#34;y"');
  });

  it('webIndexHtml says when the server renders design exports', () => {
    expect(webIndexHtml(INDEX, 'tok', 'linux', { designExport: true })).toContain('<meta name="oide-web" content="tok" data-platform="linux" data-export="1" />');
    expect(webIndexHtml(INDEX, 'tok', 'linux', { designExport: false })).not.toContain('data-export');
  });

  it('webIndexHtml prepends the marker when there is no <head>', () => {
    const html = webIndexHtml('<body>x</body>', 'tok', 'linux');
    expect(html.startsWith('<meta name="oide-web" content="tok"')).toBe(true);
  });

  it('frameCsp adds sandbox allow-scripts and frame-ancestors self, once', () => {
    const csp = frameCsp("default-src 'none'; script-src 'self'");
    expect(csp).toBe("sandbox allow-scripts; default-src 'none'; script-src 'self'; frame-ancestors 'self'");
    expect(frameCsp("default-src 'none'; sandbox allow-scripts allow-forms")).toBe("default-src 'none'; sandbox allow-scripts allow-forms; frame-ancestors 'self'");
    expect(frameCsp("sandbox; default-src 'none'")).toMatch(/^sandbox; default-src/);
    expect(frameCsp("default-src 'none'").match(/sandbox/g)).toHaveLength(1);
  });

  describe('isSameOrigin', () => {
    const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;

    it('accepts requests without Origin and without cross-site metadata', () => {
      expect(isSameOrigin(req({ host: 'localhost:8317' }))).toBe(true);
      expect(isSameOrigin(req({ host: 'localhost:8317', 'sec-fetch-site': 'same-origin' }))).toBe(true);
    });

    it('accepts an Origin matching the Host (case-insensitive)', () => {
      expect(isSameOrigin(req({ host: 'localhost:8317', origin: 'http://localhost:8317' }))).toBe(true);
      expect(isSameOrigin(req({ host: 'oide.example.com', origin: 'https://OIDE.example.com' }))).toBe(true);
    });

    it('accepts an Origin whose host name matches when a proxy drops the port from Host', () => {
      expect(isSameOrigin(req({ host: 'oide.example.com', origin: 'https://oide.example.com:8443' }))).toBe(true);
    });

    it('refuses another origin, another site, same-site and a malformed Origin', () => {
      expect(isSameOrigin(req({ host: 'localhost:8317', origin: 'http://evil.example' }))).toBe(false);
      expect(isSameOrigin(req({ host: 'localhost:8317', 'sec-fetch-site': 'cross-site' }))).toBe(false);
      expect(isSameOrigin(req({ host: 'localhost:8317', 'sec-fetch-site': 'same-site' }))).toBe(false);
      expect(isSameOrigin(req({ host: 'localhost:8317', origin: 'not a url' }))).toBe(false);
      expect(isSameOrigin(req({ host: 'localhost:8317', origin: 'null' }))).toBe(false);
    });

    it('refuses an Origin on another port when the Host has a port', () => {
      expect(isSameOrigin(req({ host: 'localhost:8317', origin: 'http://localhost:9999' }))).toBe(false);
      expect(isSameOrigin(req({ host: '[::1]:8317', origin: 'http://[::1]:8317' }))).toBe(true);
    });

    it('refuses an Origin when there is no Host header', () => {
      expect(isSameOrigin(req({ origin: 'http://localhost:8317' }))).toBe(false);
    });
  });
});
