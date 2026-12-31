import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect as connectTcp, type AddressInfo, type LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { Supervisor, type SettingsProvider } from '@oide/agent-core';
import { formatVaultFetch, OideMcpServer, VAULT_FETCH_LIMITS, VaultFetchInput, type VaultFetchOutcome } from '@oide/mcp-server';
import { CliInfo, Settings, type AgentEvent, type VaultAddEntryInput, type VaultLogRow, type VaultNotice } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { LogManager } from '../../reliability/logger.js';
import { Redactor } from '../../reliability/redact.js';
import { VaultAccess, type VaultAgent } from './access.js';
import { VaultAsks, type VaultAsksOptions } from './ask.js';
import { VaultEntries } from './entries.js';
import { readFetch, refuseOtherHost, VaultFetches, type VaultFetchesOptions } from './fetch.js';
import { VaultPerson } from './person.js';
import { REMOVED } from './redact.js';
import { VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
/** With what each encoding writes differently. */
const TOKEN = 'MARKER+7f/3a"\\&=%x';
const LOGIN = { username: 'deploy', password: 'MÄRKER word+7f/3a"\\&=%' };
const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/** Made for this test only, for api.example.test: `openssl req -x509 -newkey ec …`. */
const TLS = {
  key: `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgnY8FFrpB9FAv4nL4
2+B3N1tPt5utUjAQuRKkNYFpg6ahRANCAATtZoGkffpTPpllFfxzFXIqcCRZPHlA
/Crbjf6p078YUPLPYubkkoOLMxM31nJRA5BoknOSAK6KwUDcx/AehqM8
-----END PRIVATE KEY-----
`,
  cert: `-----BEGIN CERTIFICATE-----
MIIBnDCCAUKgAwIBAgIUE9mht+Pgthq10SMTmyzoJTG2eHIwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJb0lERSB0ZXN0MCAXDTI2MTIyODAxNDEwMVoYDzIxMjYxMjA0
MDE0MTAxWjAUMRIwEAYDVQQDDAlvSURFIHRlc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAATtZoGkffpTPpllFfxzFXIqcCRZPHlA/Crbjf6p078YUPLPYubkkoOL
MxM31nJRA5BoknOSAK6KwUDcx/AehqM8o3AwbjAdBgNVHQ4EFgQUGxWy22yvU6/c
A09dsX9JYFveG40wHwYDVR0jBBgwFoAUGxWy22yvU6/cA09dsX9JYFveG40wDwYD
VR0TAQH/BAUwAwEB/zAbBgNVHREEFDASghBhcGkuZXhhbXBsZS50ZXN0MAoGCCqG
SM49BAMCA0gAMEUCIQCHKBTJSxxrjem+M6H9P88/GH3lyeoxIIjtlIx778VaewIg
aOS8L6IQiqXhMM3FfpL+qblS+PmqZmRhqLLjZSdmcJw=
-----END CERTIFICATE-----
`,
};

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function until<T>(fn: () => T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 5))) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

interface Got {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
  aborted: boolean;
}

/** A server on this computer that keeps what it gets. */
async function serve(answer: (got: Got, res: ServerResponse) => void, tls = false) {
  const requests: Got[] = [];
  let connections = 0;
  const handle: RequestListener = (req, res) => {
    const got: Got = { method: req.method!, url: req.url!, headers: req.headers, body: '', aborted: false };
    requests.push(got);
    res.on('close', () => (got.aborted = !res.writableFinished));
    req.on('data', (d: Buffer) => (got.body += d.toString()));
    req.on('end', () => answer(got, res));
  };
  const server = tls ? createTlsServer(TLS, handle) : createServer(handle);
  server.on('connection', () => connections++);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((r) => server.close(r));
  });
  return { requests, connections: () => connections, port: (server.address() as AddressInfo).port };
}

const ok = (_got: Got, res: ServerResponse) => void res.setHeader('Content-Type', 'text/plain').end('fine');

type Entry = Partial<Pick<VaultAddEntryInput, 'hosts' | 'commands' | 'value'>>;

/** The Vault as core.ts puts it together, with one entry; its log is a real file without a redactor. */
async function vaultWith(entry: Entry, o: Pick<VaultFetchesOptions, 'connection' | 'timeoutMs'> = {}, agent?: (id: string) => VaultAgent | undefined, waiting: Partial<VaultAsksOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-vault-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  class NoRedaction extends Redactor {
    override string = (s: string) => s;
    override format = (args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10 }))).join(' ');
  }
  const logs = new LogManager({ dir, level: 'debug', redactor: new NoRedaction() });
  const db = openDatabase(':memory:');
  cleanups.push(() => db.close());
  const store = new VaultStore(db, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const log = logs.main;
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const known = agent ?? ((id: string) => (id === 'a' ? { title: 'Agent a', live: true, spec: { projectId: 'p1' } } : undefined));
  const access = new VaultAccess({ store, person, agent: known, projectName: () => 'Project one', scheduleName: () => undefined, changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  entries.onRemoved((id) => access.entryRemoved(id));
  const asks: VaultAsks = new VaultAsks({ store, vault, access, agent: known, setWait: () => {}, wake: () => undefined, log, ...waiting });
  const sent: unknown[] = [];
  const fetches = new VaultFetches({ store, vault, access, asks, sent: (_id, { as, result }) => void sent.push([as, result]), ...o });
  await vault.create(PASS);
  const { id } = entries.add({ name: 'api', note: '', hosts: [], commands: [], value: { kind: 'token', token: TOKEN }, ...entry });

  const fetch = (input: Record<string, unknown>, signal?: AbortSignal): Promise<VaultFetchOutcome> =>
    fetches.fetch({ agentId: 'a' }, VaultFetchInput.parse({ entry: 'api', reason: 'To read the list.', ...input }), signal);
  const rows = (): VaultLogRow[] => store.log.list({ limit: 200 }).rows;
  return {
    id, store, vault, access, entries, asks, fetches, fetch, sent, rows, log,
    allow: () => access.give({ how: 'session', entry: id, agent: 'a' }, desktop),
    requests: () => access.listRequests(desktop),
    answer: (decision: 'once' | 'session' | 'denied') => access.answer({ id: access.listRequests(desktop)[0]!.id, decision }, desktop),
    results: () => rows().flatMap(({ event }) => (event.kind === 'access' && event.result ? [{ target: event.target, result: event.result }] : [])),
    logFiles: () => {
      logs.flush();
      return readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .map((f) => join(dir, f))
        .filter((f) => statSync(f).isFile())
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n');
    },
  };
}

/** A server, an entry for it, and access. */
async function ready(answer: Parameters<typeof serve>[0], entry: Entry = {}, o: Parameters<typeof vaultWith>[1] = {}) {
  const server = await serve(answer);
  const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`], ...entry }, o);
  await t.allow();
  return { ...t, server, url: `http://127.0.0.1:${server.port}` };
}

const b64 = (s: string) => Buffer.from(s).toString('base64');
/** Every way the credential can stand in an answer, by name. */
const formsOf = (value: string, user = ''): Record<string, string> => ({
  plain: value,
  base64: b64(value),
  'base64 for urls': Buffer.from(value).toString('base64url'),
  'the Basic pair': b64(`${user}:${value}`),
  'base64 inside something longer': b64(`{"a":"${value}"}`),
  'base64 one byte further': b64(`{"ab":"${value}"}`),
  'base64 two bytes further': b64(`{"abc":"${value}"}`),
  'url-encoded': encodeURIComponent(value),
  'url-encoded, small letters': encodeURIComponent(value).replace(/%../g, (x) => x.toLowerCase()),
  'as a form': new URLSearchParams({ v: value }).toString().slice(2),
  'in JSON': JSON.stringify(value).slice(1, -1),
  'in JSON, only ASCII': JSON.stringify(value).slice(1, -1).replace(/[^\x20-\x7e]|[&/]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
  'in JSON in JSON': JSON.stringify(JSON.stringify(value)).slice(3, -3),
});

const found = (text: string, forms: Record<string, string>) => Object.entries(forms).flatMap(([name, form]) => (text.includes(form) ? [name] : []));

describe('how the credential goes in', () => {
  const login: Entry = { value: { kind: 'login', ...LOGIN } };
  it.each<[string, Entry, Record<string, unknown>, Partial<Got>]>([
    ['Bearer for a token', {}, {}, { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } }],
    ['a named header', {}, { credential: { as: 'header', header: 'X-Api-Key' } }, { headers: { 'x-api-key': TOKEN } }],
    ['Basic with a token', {}, { credential: { as: 'basic', username: 'bot' } }, { headers: { authorization: `Basic ${b64(`bot:${TOKEN}`)}` } }],
    ['Basic for a login', login, {}, { headers: { authorization: `Basic ${b64(`${LOGIN.username}:${LOGIN.password}`)}` } }],
    [
      'a form',
      login,
      { method: 'POST', body: 'a=1&pw=x', credential: { as: 'form', secretAt: 'pw', usernameAt: 'user' } },
      { method: 'POST', body: new URLSearchParams([['a', '1'], ['pw', LOGIN.password], ['user', LOGIN.username]]).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } },
    ],
    [
      'JSON, with every other number as it was',
      {},
      { method: 'post', body: '{"id": 12345678901234567890, "list": [{}]}', credential: { as: 'json', secretAt: '/list/0/~1key' } },
      { method: 'POST', body: `{"id":12345678901234567890,"list":[{"/key":${JSON.stringify(TOKEN)}}]}`, headers: { 'content-type': 'application/json' } },
    ],
  ])('%s', async (_name, entry, input, expected) => {
    const t = await ready(ok, entry);
    expect(await t.fetch({ url: `${t.url}/v1?q=1`, headers: { 'X-Mine': 'yes' }, ...input })).toMatchObject({ outcome: 'answered', status: 200, body: { text: 'fine' } });
    expect(t.server.requests).toEqual([expect.objectContaining({ ...expected, url: '/v1?q=1', headers: expect.objectContaining({ ...expected.headers, 'x-mine': 'yes' }) })]);
  });

  it('a JSON place never reaches the objects of oIDE itself', async () => {
    const t = await ready(ok);
    await t.fetch({ url: t.url, method: 'POST', credential: { as: 'json', secretAt: '/__proto__/leak' } });
    expect(t.server.requests[0]!.body).toBe(`{"__proto__":{"leak":${JSON.stringify(TOKEN)}}}`);
    expect(({} as { leak?: string }).leak).toBeUndefined();
  });

  it('files and SSH keys cannot be used, nor a login as Bearer; nobody is asked', async () => {
    const t = await vaultWith({ commands: ['deploy'], value: { kind: 'file', content: TOKEN } });
    await expect(t.fetch({ url: 'https://api.example.test/' })).rejects.toThrow('A file cannot be used in a web request');
    t.entries.makeSshKey({ name: 'key', note: '', hosts: ['api.example.test'] });
    await expect(t.fetch({ entry: 'key', url: 'https://api.example.test/' })).rejects.toThrow('An SSH key cannot be used in a web request');
    t.entries.add({ name: 'login', note: '', hosts: ['api.example.test'], commands: [], value: { kind: 'login', ...LOGIN } });
    await expect(t.fetch({ entry: 'login', url: 'https://api.example.test/', credential: { as: 'bearer' } })).rejects.toThrow('A login goes in as basic, form or json.');
    expect(t.requests()).toEqual([]);
  });

  it('a value that cannot go in a header is not sent, and the log says so', async () => {
    const t = await ready(ok, { value: { kind: 'token', token: 'MARKER\nInjected: yes' } });
    expect(await t.fetch({ url: t.url })).toEqual({ outcome: 'stopped', why: 'not-sent' });
    expect(t.server.connections()).toBe(0);
    expect(t.results()).toMatchObject([{ result: { ok: false, stopped: 'not-sent' } }]);
  });
});

describe('the answer', () => {
  it.each<[string, Entry, string, string]>([
    ['token', {}, TOKEN, ''],
    ['login', { value: { kind: 'login', ...LOGIN } }, LOGIN.password, LOGIN.username],
  ])('holds the %s in no form that the server echoes', async (_kind, entry, value, user) => {
    const forms = formsOf(value, user);
    const t = await ready((got, res) => {
      for (const [i, form] of Object.values(forms).entries()) res.setHeader(`X-Echo-${i}`, Buffer.from(`<${form}>`).toString('latin1'));
      res.setHeader('X-Latin-1', `<${value}>`);
      res.setHeader('X-Sent', got.headers.authorization!);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(`${JSON.stringify({ got: got.headers })}\n${Object.values(forms).map((f) => `<${f}>`).join('\n')}\nthe end`);
    }, entry);
    const answer = await t.fetch({ url: t.url });
    const text = formatVaultFetch(answer).text;
    expect(found(text, forms)).toEqual([]);
    expect(text).not.toMatch(/M.RKER/);
    // Nor a part of it in what is left of the Base64.
    for (const [run] of text.matchAll(/[\w+/-]{6,}/g)) for (const skip of [0, 1, 2, 3]) expect(Buffer.from(run.slice(skip), 'base64').toString('latin1')).not.toMatch(/RKER|7f\/3a/);
    // Only the value is gone.
    expect(text).toContain(`X-Echo-0: <${REMOVED}>`);
    expect(text).toContain(`X-Latin-1: <${REMOVED}>`);
    expect(text.split(REMOVED).length).toBeGreaterThan(2 * Object.keys(forms).length);
    expect(text).toMatch(/^Answered 200\n[^]*\nthe end$/);
  });

  it('Set-Cookie is left out, and the answer says so', async () => {
    const t = await ready((_got, res) => void res.setHeader('Set-Cookie', ['sid=1', 'b=2']).setHeader('Content-Type', 'text/plain').end('hello'));
    const answer = await t.fetch({ url: t.url });
    expect(answer).toMatchObject({ cookiesLeftOut: true });
    const { text } = formatVaultFetch(answer);
    expect(text).toContain('Set-Cookie was left out.');
    expect(text).not.toContain('sid=1');
  });

  it.each<[string, Record<string, string>, Buffer, object]>([
    ['an image', { 'Content-Type': 'image/png' }, Buffer.from(TOKEN), { type: 'image/png', bytes: TOKEN.length, why: 'not-text' }],
    ['text that is none', { 'Content-Type': 'text/plain' }, Buffer.from([0xff, 0xfe, 0x4d]), { type: 'text/plain', bytes: 3, why: 'not-text' }],
    ['UTF-16 that does not say so', { 'Content-Type': 'text/plain' }, Buffer.from(TOKEN, 'utf16le'), { type: 'text/plain', bytes: TOKEN.length * 2, why: 'not-text' }],
    ['a compressed one', { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' }, Buffer.from('abc'), { type: 'text/plain', bytes: 3, why: 'not-text' }],
    ['one that is too large', { 'Content-Type': 'text/plain' }, Buffer.alloc(VAULT_FETCH_LIMITS.bytes + 1, 'a'), { type: 'text/plain', why: 'too-large' }],
    ['UTF-16 that says so', { 'Content-Type': 'text/plain; charset=utf-16le' }, Buffer.from(`<${TOKEN}>`, 'utf16le'), { text: `<${REMOVED}>` }],
  ])('%s', async (_name, headers, body, expected) => {
    const t = await ready((_got, res) => void res.writeHead(200, headers).end(body));
    const answer = await t.fetch({ url: t.url });
    expect(answer).toMatchObject({ status: 200 });
    expect((answer as { body: unknown }).body).toEqual(expected);
  });

  it('a redirect to another host is not followed, and that host gets no request', async () => {
    const other = await serve(ok);
    const t = await ready((_got, res) => void res.writeHead(302, { Location: `http://127.0.0.1:${other.port}/?t=${encodeURIComponent(TOKEN)}` }).end());
    const answer = await t.fetch({ url: t.url });
    const { text } = formatVaultFetch(answer);
    expect(text).toContain('Answered 302\nThe redirect was not followed.');
    expect(text).toContain(`Location: http://127.0.0.1:${other.port}/?t=${REMOVED}`);
    expect(other.connections()).toBe(0);
    expect(t.server.requests).toHaveLength(1);
  });
});

describe('what is refused, before anybody is asked', () => {
  it.each<[string, Record<string, unknown>, RegExp]>([
    ['a URL with a user name', { url: 'https://me@api.example.test/' }, /may not hold a user name or password/],
    ['one with an empty user name', { url: 'https://@api.example.test/' }, /may not hold a user name or password/],
    ['one that hides the host behind a user name', { url: 'https://api.example.test:443@evil.example/' }, /may not hold a user name or password/],
    ['one with a backslash', { url: 'https://evil.example\\@api.example.test/' }, /plain ASCII/],
    ['a host with look-alike letters', { url: 'https://\u0430pi.example.test/' }, /plain ASCII characters.*xn--/],
    ['plain HTTP to a real host', { url: 'http://api.example.test/' }, /Plain http is only for localhost/],
    ['plain HTTP to localhost that the entry does not name', { url: 'http://localhost:9/' }, /only possible when the entry names/],
    ['another protocol', { url: 'file:///etc/passwd' }, /Only https/],
    ['an IPv6 address', { url: 'https://[::1]/' }, /full host name/],
    ...['Host', 'authorization', 'Cookie', 'Proxy-Authorization', 'Content-Length', 'Transfer-Encoding', 'X-Forwarded-Host', 'X-HTTP-Method-Override'].map(
      (name): [string, Record<string, unknown>, RegExp] => [`the header ${name}`, { headers: { [name]: 'x' } }, new RegExp(`You cannot set the header ${name}`)],
    ),
    ['a header with a line break', { headers: { 'X-Mine': 'a\r\nHost: evil.example' } }, /The header X-Mine has a line break in it/],
    ['a header name with a line break', { headers: { 'X-Mine\r\nHost': 'a' } }, /A header name has a character/],
    ['the credential in Host', { credential: { as: 'header', header: 'Host' } }, /cannot go in the header Host/],
    ['port 0', { url: 'https://api.example.test:0/' }, /a port from 1 to 65535/],
    ['a place below a number in the JSON body', { method: 'POST', body: '{"a":1}', credential: { as: 'json', secretAt: '/a/b' } }, /The JSON body has no place \/a\/b\./],
    ['a place that the JSON body does not have', { method: 'POST', body: '[1]', credential: { as: 'json', secretAt: '/x' } }, /has no place/],
  ])('%s', async (_name, input, why) => {
    const t = await vaultWith({ hosts: ['api.example.test'] });
    await expect(t.fetch({ url: 'https://api.example.test/', ...input })).rejects.toThrow(why);
    expect(t.requests()).toEqual([]);
    expect(t.rows().filter((r) => r.event.kind === 'access')).toEqual([]);
  });

  it.each([
    ['a look-alike host', 'https://api.example.test.evil.example/'],
    ['a similar name', 'https://api-example.test/'],
    ['a subdomain', 'https://x.api.example.test/'],
    ['another port', 'https://api.example.test:8443/'],
  ])('%s: the sender refuses it with any access but a yes for that one use, and the person is asked', async (_name, url) => {
    const t = await vaultWith({ hosts: ['api.example.test'] });
    const access = await t.allow();
    const plan = readFetch(VaultFetchInput.parse({ entry: 'api', url, reason: 'x' }));
    const entry = t.entries.read(t.id);
    for (const a of [undefined, access, { how: 'once' as const, use: { host: 'api.example.test' } }]) expect(() => refuseOtherHost(plan, entry, a)).toThrow(`${plan.use.host} is not one of the hosts of this entry.`);
    expect(() => refuseOtherHost(plan, entry, { how: 'once', use: plan.use })).not.toThrow();

    const asked = t.fetch({ url });
    await until(() => t.requests().length, 'the request');
    expect(t.requests()).toMatchObject([{ outside: true, use: { host: plan.use.host, method: 'GET', url } }]);
    await expect(t.answer('session')).rejects.toThrow('Allow it once');
    await t.answer('denied');
    expect(await asked).toEqual({ outcome: 'denied', name: 'api' });
  });
});

describe('asking', () => {
  it('shows the method and the whole address; a yes is for that request only', async () => {
    const server = await serve(ok);
    const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`] });
    const url = `http://127.0.0.1:${server.port}/items?private=1`;
    const asked = t.fetch({ url: `${url}#part`, method: 'DELETE' });
    await until(() => t.requests().length, 'the request');
    expect(t.requests()).toMatchObject([{ outside: false, reason: 'To read the list.', use: { host: `127.0.0.1:${server.port}`, method: 'DELETE', url } }]);
    expect(server.connections()).toBe(0);
    await t.answer('once');
    expect(await asked).toMatchObject({ outcome: 'answered', status: 200 });
    // Used up.
    const drop = new AbortController();
    const again = t.fetch({ url, method: 'DELETE' }, drop.signal);
    await until(() => t.requests().length, 'the second request');
    // One that waits for its use is not for another method.
    drop.abort();
    expect(await again).toEqual({ outcome: 'dropped' });
    await t.answer('once');
    const other = t.fetch({ url, method: 'GET' });
    await until(() => t.requests().length, 'the third request');
    await t.answer('denied');
    expect(await other).toEqual({ outcome: 'denied', name: 'api' });
    expect(await t.fetch({ url, method: 'DELETE' })).toMatchObject({ outcome: 'answered' });
    expect(server.requests.map((r) => r.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('a planning agent waits for the person too, and nothing is sent after a no', async () => {
    const server = await serve(ok);
    const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`] }, {}, (id) => (id === 'a' ? { title: 'Plan: add SSO', live: true, spec: { projectId: 'p1', boardPlan: true } } : undefined));
    const url = `http://127.0.0.1:${server.port}/items`;
    const denied = t.fetch({ url });
    await until(() => t.requests().length, 'the request');
    expect(t.requests()).toMatchObject([{ agent: { id: 'a', name: 'Plan: add SSO' }, use: { method: 'GET', url } }]);
    await t.answer('denied');
    expect(await denied).toEqual({ outcome: 'denied', name: 'api' });
    expect(server.connections()).toBe(0);
    const allowed = t.fetch({ url });
    await until(() => t.requests().length, 'the second request');
    await t.answer('once');
    expect(await allowed).toMatchObject({ outcome: 'answered', status: 200 });
    expect(server.requests).toHaveLength(1);
  });

  it('a yes still counts when the entry was renamed during the wait', async () => {
    const server = await serve(ok);
    const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`] });
    const asked = t.fetch({ url: `http://127.0.0.1:${server.port}/` });
    await until(() => t.requests().length, 'the request');
    await t.entries.edit({ id: t.id, name: 'another name' }, desktop);
    await t.answer('once');
    expect(await asked).toMatchObject({ outcome: 'answered', status: 200 });
  });

  it('a once from vault_ask for the host is for one request there', async () => {
    const server = await serve(ok);
    const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`] });
    const asked = t.asks.ask({ agentId: 'a' }, { entry: 'api', use: { host: `127.0.0.1:${server.port}` }, reason: 'Soon' });
    await until(() => t.requests().length, 'the request');
    await t.answer('once');
    expect(await asked).toMatchObject({ outcome: 'allowed', how: 'once' });
    const url = `http://127.0.0.1:${server.port}/`;
    expect(await t.fetch({ url })).toMatchObject({ outcome: 'answered' });
    void t.fetch({ url }).catch(() => {});
    await until(() => t.requests().length, 'the request for the second one');
    expect(server.requests).toHaveLength(1);
  });

  it('logs method, host, path without the query, and the status', async () => {
    const t = await ready((_got, res) => void res.writeHead(404).end());
    await t.fetch({ url: `${t.url}/a/b?private=1`, method: 'PUT', body: 'x' });
    expect(t.results()).toEqual([{ target: { host: `127.0.0.1:${t.server.port}`, method: 'PUT', path: '/a/b' }, result: { ok: false, code: 404 } }]);
    expect(JSON.stringify(t.rows())).not.toContain('private');
    expect(t.sent).toEqual([['bearer', 'refused']]);
  });
});

describe('without an answer in time', () => {
  async function late() {
    let timeUp = () => {};
    const told: VaultNotice[] = [];
    const server = await serve(ok);
    const host = `127.0.0.1:${server.port}`;
    const t = await vaultWith({ hosts: [host] }, {}, undefined, { after: (_ms, fn) => ((timeUp = fn), () => {}), wake: (_id, msg) => void told.push(msg) });
    return { ...t, server, told, use: { host, method: 'GET' as const, url: `http://${host}/a?private=1` }, timeUp: () => timeUp() };
  }

  it('the agent goes on, hears the late yes once, and the same call then sends the request', async () => {
    const t = await late();
    const call = t.fetch({ url: t.use.url });
    t.timeUp();
    const answer = await call;
    expect(answer).toEqual({ outcome: 'no-answer', name: 'api' });
    expect(formatVaultFetch(answer)).toEqual({ text: expect.stringMatching(/^There is no answer yet for api\. /), isError: true });
    // Kept whole for a restart, encrypted: the person has to see it all then too.
    expect(t.store.listRequests()).toMatchObject({ requests: [{ use: t.use }], damaged: [] });

    await t.answer('once');
    expect(t.told).toEqual([{ kind: 'oide-notice', notice: 'vault-allowed', name: 'api', how: 'once', use: t.use }]);
    expect(t.server.connections()).toBe(0);
    expect(await t.fetch({ url: t.use.url })).toMatchObject({ outcome: 'answered', status: 200 });
    expect(t.told).toHaveLength(1);
    expect(t.server.requests).toHaveLength(1);
    // The query is in no row, also not in the one that says there was no answer.
    expect(t.rows().some(({ event }) => event.kind === 'access' && event.decision === 'no-answer' && event.stillOpen)).toBe(true);
    expect(JSON.stringify(t.rows())).not.toContain('private');
  });

  it('also while the Vault is locked; after the unlock the agent is told to ask again', async () => {
    const t = await late();
    t.vault.lock();
    const call = t.fetch({ url: t.use.url });
    t.timeUp();
    const answer = await call;
    expect(answer).toEqual({ outcome: 'no-answer' });
    expect(formatVaultFetch(answer)).toEqual({ text: expect.stringMatching(/^The Vault is still locked\. /), isError: true });
    await t.vault.unlock(PASS);
    expect(t.told).toEqual([{ kind: 'oide-notice', notice: 'vault-unlocked' }]);
    expect(t.server.connections()).toBe(0);
    expect(t.rows().find(({ event }) => event.kind === 'access' && event.decision === 'no-answer')?.event).toMatchObject({ target: { host: t.use.host, method: 'GET', path: '/a' } });
    expect(JSON.stringify(t.rows())).not.toContain('private');
  });

  it('a call that waits for the unlock is sent after it when there is access already', async () => {
    const t = await late();
    await t.access.give({ how: 'always', entry: t.id, to: { kind: 'agent', id: 'a' }, passphrase: PASS }, desktop);
    t.vault.lock();
    const call = t.fetch({ url: t.use.url });
    expect(t.server.connections()).toBe(0);
    await t.vault.unlock(PASS);
    expect(await call).toMatchObject({ outcome: 'answered', status: 200 });
    expect(t.told).toEqual([]);
  });

  it('a request nobody can answer any more, and one covered by access after an unlock, are logged without the query too', async () => {
    const t = await late();
    const call = t.fetch({ url: t.use.url });
    t.timeUp();
    await call;
    t.entries.remove(t.id);
    expect(t.told).toEqual([{ kind: 'oide-notice', notice: 'vault-gone', name: 'api' }]);
    expect(JSON.stringify(t.rows())).not.toContain('private');

    const u = await late();
    await u.access.give({ how: 'always', entry: u.id, to: { kind: 'agent', id: 'a' }, passphrase: PASS }, desktop);
    // As a crash can leave it.
    u.store.addRequest({ id: 'left', at: 1, agent: 'a', project: 'p1', entry: u.id, name: 'api', use: u.use, reason: 'Left behind' });
    u.vault.lock();
    await u.vault.unlock(PASS);
    expect(u.told).toMatchObject([{ notice: 'vault-allowed', how: 'always', use: u.use }]);
    expect(u.rows().find(({ event }) => event.kind === 'access' && event.reason === 'Left behind')?.event).toMatchObject({ decision: 'always', target: { path: '/a' } });
    expect(JSON.stringify(u.rows())).not.toContain('private');
  });
});

describe('ending a request under way', () => {
  /** Sends the first part of the answer and then nothing. */
  const slow = (_got: Got, res: ServerResponse) => void res.writeHead(200, { 'Content-Type': 'text/plain' }).write('the first part');
  type T = Awaited<ReturnType<typeof ready>>;

  it.each<[string, (t: T) => unknown, string]>([
    [
      'revoke',
      async (t) => {
        const access = (await t.access.listWithOpen(desktop)).access[0]!;
        expect(access.open).toBe(1);
        expect(t.access.revoke(access.id, desktop)).toEqual({ closed: 1 });
      },
      'revoked',
    ],
    ['archive', (t) => t.fetches.agentGone('a'), 'archived'],
    ['lock', (t) => t.vault.lock(), 'locked'],
    ['removing the entry', (t) => t.entries.remove(t.id), 'removed'],
  ])('%s during a slow answer aborts it, and the log says so', async (_name, end, why) => {
    const t = await ready(slow);
    const answer = t.fetch({ url: `${t.url}/slow` });
    await until(() => t.server.requests.length, 'the request');
    await end(t);
    expect(await answer).toEqual({ outcome: 'stopped', why });
    await until(() => t.server.requests[0]!.aborted, 'the end of the connection');
    if (why === 'locked') await t.vault.unlock(PASS);
    expect(t.results()).toEqual([{ target: { host: `127.0.0.1:${t.server.port}`, method: 'GET', path: '/slow' }, result: { ok: false, stopped: why } }]);
  });

  it('a dropped call and the time limit do too', async () => {
    const t = await ready(slow, {}, { timeoutMs: 300 });
    const drop = new AbortController();
    const dropped = t.fetch({ url: t.url }, drop.signal);
    await until(() => t.server.requests.length, 'the request');
    drop.abort();
    expect(await dropped).toEqual({ outcome: 'stopped', why: 'cancelled' });
    expect(await t.fetch({ url: t.url })).toEqual({ outcome: 'stopped', why: 'timed-out' });
    expect(t.results().map((r) => r.result.stopped)).toEqual(['timed-out', 'cancelled']);
  });
});

describe('HTTPS', () => {
  const toHere: LookupFunction = (_host, options, done) => (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));

  it('is sent to the name that was checked, with a certificate that is valid for it', async () => {
    const server = await serve(ok, true);
    const t = await vaultWith({ hosts: [`api.example.test:${server.port}`] }, { connection: { lookup: toHere, ca: TLS.cert } });
    await t.allow();
    expect(await t.fetch({ url: `https://API.example.test.:${server.port}/x` })).toMatchObject({ outcome: 'answered', body: { text: 'fine' } });
    expect(server.requests[0]!.headers).toMatchObject({ host: `api.example.test:${server.port}`, authorization: `Bearer ${TOKEN}` });
  });

  it.each([
    ['nobody vouches for', 'api.example.test', undefined],
    ['is for another name', 'other.example.test', TLS.cert],
  ])('a certificate that %s ends it before anything is sent', async (_name, host, ca) => {
    const server = await serve(ok, true);
    const t = await vaultWith({ hosts: [`${host}:${server.port}`] }, { connection: { lookup: toHere, ...(ca ? { ca } : {}) } });
    await t.allow();
    expect(await t.fetch({ url: `https://${host}:${server.port}/` })).toMatchObject({ outcome: 'stopped', why: 'certificate' });
    expect(server.requests).toEqual([]);
    expect(t.results()).toMatchObject([{ result: { ok: false, stopped: 'certificate' } }]);
  });
});

describe('the value is found nowhere', () => {
  const forms = formsOf(TOKEN);

  it('not in a log row, the log files or an error, also when the connection fails or breaks', async () => {
    const t = await ready((got, res) => {
      if (got.url === '/break') res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Echo': TOKEN }).write(TOKEN, () => res.destroy());
      else if (got.url === '/garbage') res.socket!.end(`HTTP/1.1 200 ${TOKEN}\r\nBad header ${TOKEN}\r\n\r\n`);
      else res.end(TOKEN);
    });
    const said: string[] = [];
    const go = async (input: Record<string, unknown>) => {
      const r = await t.fetch(input).then(formatVaultFetch, (e: unknown) => ({ text: inspect(e, { depth: 10, showHidden: true }) }));
      said.push(r.text);
      return r.text;
    };
    expect(await go({ url: `${t.url}/ok` })).toContain('Answered 200');
    expect(await go({ url: `${t.url}/break` })).toContain('The connection failed or broke off.');
    expect(await go({ url: `${t.url}/garbage` })).toContain('The connection failed or broke off.');
    expect(await go({ url: `${t.url}/x`, headers: { Host: 'x' } })).toContain('You cannot set the header');
    // A port where nobody listens any more.
    const gone = await serve(ok);
    const { port } = gone;
    await cleanups.pop()!();
    await new Promise<void>((r) => connectTcp(port, '127.0.0.1').on('error', () => r()));
    await t.entries.edit({ id: t.id, hosts: [`127.0.0.1:${t.server.port}`, `127.0.0.1:${port}`], passphrase: PASS }, desktop);
    expect(await go({ url: `http://127.0.0.1:${port}/` })).toContain('ECONNREFUSED');

    expect(t.results()).toHaveLength(4);
    t.log.warn('the log files are read');
    expect(t.logFiles()).toContain('the log files are read');
    for (const text of [...said, inspect(t.rows(), { depth: 10 }), JSON.stringify(t.rows()), t.logFiles(), JSON.stringify(t.sent)]) {
      expect(found(text, forms)).toEqual([]);
      expect(text).not.toContain('MARKER');
    }
  });

  it('not in the transcript of an agent that called the tool', { timeout: 30_000 }, async () => {
    const server = await serve((got, res) => void res.setHeader('Content-Type', 'application/json').end(JSON.stringify(got.headers)));
    const late: { sup?: Supervisor } = {};
    const t = await vaultWith({ hosts: [`127.0.0.1:${server.port}`] }, {}, (id) => {
      const [s, spec] = [late.sup?.get(id), late.sup?.spec(id)];
      return s && spec && { title: s.title, spec, live: true };
    });
    const vault = Object.assign(t.asks, { fetch: t.fetches.fetch.bind(t.fetches) });
    const mcp = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-vault-')), vault });
    await mcp.start();
    const settings = Settings.parse({ claude: { allowBypass: true }, models: {}, agents: { maxRunning: 1, notifications: {} }, permissions: {}, ui: {} });
    const cli = CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} });
    const provider: SettingsProvider = { get: () => settings, cli: () => cli, project: () => ({ path: '/repo', name: 'repo', trusted: true, rules: { allow: [], deny: [] } }) };
    const events: AgentEvent[] = [];
    const sup = new Supervisor({
      worktrees: { create: async () => ({ path: mkdtempSync(join(tmpdir(), 'oide-vault-wt-')), branch: 'oide/x', baseRef: 'main' }) },
      sink: { append: (e) => void events.push(e) },
      settings: provider,
      broker: mcp,
    });
    late.sup = sup;
    cleanups.push(async () => {
      await sup.shutdown();
      await mcp.close();
    });
    const args = { entry: 'api', url: `http://127.0.0.1:${server.port}/me`, reason: 'To see who I am.' };
    await sup.spawn({ projectId: 'p1', title: 'Look', goal: `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__vault_fetch] [fake-args:${JSON.stringify(args)}]`, mode: 'bypassPermissions', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await until(() => t.requests().length, 'the request');
    await t.answer('once');
    const result = await until(() => events.find((e) => e.type === 'tool-result' && JSON.stringify(e).includes('Answered 200')), 'the answer in the transcript');
    expect(JSON.stringify(result)).toContain(REMOVED);
    expect(server.requests[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(events.some((e) => e.type === 'permission-request')).toBe(false);
    expect(found(JSON.stringify(events), forms)).toEqual([]);
    expect(JSON.stringify(events)).not.toContain('MARKER');
  });
});
