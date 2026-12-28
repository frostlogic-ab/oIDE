import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authorize, oauthKeys, saveHeaderToken, TokenSource } from '../src/oauth.js';
import { SecretsLockedError } from '../src/interfaces.js';
import { lockableSecrets, memorySecrets } from './helpers.js';

/** A fake MCP authorization server + protected resource (RFC 9728, RFC 8414, RFC 7591, PKCE). */
let server: Server;
let base = '';
const challenges = new Map<string, string>();
const log: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', base);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      log.push(`${req.method} ${u.pathname}`);
      if (u.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
      if (u.pathname.startsWith('/.well-known/oauth-authorization-server'))
        return json(200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      if (u.pathname === '/register') {
        const meta = JSON.parse(body) as Record<string, unknown>;
        return json(201, { ...meta, client_id: 'cid-dyn' });
      }
      if (u.pathname === '/authorize') {
        const code = `code-${challenges.size + 1}`;
        challenges.set(code, u.searchParams.get('code_challenge') ?? '');
        const back = new URL(u.searchParams.get('redirect_uri') ?? '');
        back.searchParams.set('code', code);
        back.searchParams.set('state', u.searchParams.get('state') ?? '');
        res.writeHead(302, { location: back.toString() }).end();
        return;
      }
      if (u.pathname === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('grant_type') === 'authorization_code') {
          const challenge = challenges.get(p.get('code') ?? '');
          const verifier = p.get('code_verifier') ?? '';
          if (!challenge || createHash('sha256').update(verifier).digest('base64url') !== challenge) return json(400, { error: 'invalid_grant' });
          return json(200, { access_token: `at-${p.get('client_id')}`, token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt-1' });
        }
        if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') === 'rt-1') return json(200, { access_token: 'at-refreshed', token_type: 'Bearer', expires_in: 3600 });
        return json(400, { error: 'invalid_grant' });
      }
      json(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** Stands in for the system browser: follows the authorize redirect to the loopback callback. */
const browser = async (url: string) => {
  void fetch(url, { redirect: 'follow' });
};

describe('MCP authorization', () => {
  it('discovers, registers a client, runs PKCE through the loopback redirect and stores tokens in the keychain', async () => {
    const secrets = memorySecrets();
    const opened: string[] = [];
    const r = await authorize({ serverId: 's1', url: `${base}/mcp`, secrets, openExternal: (u) => (opened.push(u), browser(u)), timeoutMs: 10_000 });
    expect(r).toEqual({ ok: true });
    expect(opened[0]).toMatch(/\/authorize\?/);
    expect(opened[0]).toContain('code_challenge_method=S256');
    expect(log).toContain('POST /register');
    const tokens = JSON.parse(secrets.data.get(oauthKeys.tokens('s1')) ?? '{}');
    expect(tokens.access_token).toBe('at-cid-dyn');
    expect(typeof tokens.expires_at).toBe('number');

    let now = Date.now();
    const src = new TokenSource({ serverId: 's1', url: `${base}/mcp`, secrets, now: () => now });
    expect(await src.headers()).toEqual({ authorization: 'Bearer at-cid-dyn' });
    now += 2 * 3600 * 1000; // expired: refresh with the stored refresh token
    expect(await src.headers()).toEqual({ authorization: 'Bearer at-refreshed' });
    expect(JSON.parse(secrets.data.get(oauthKeys.tokens('s1')) ?? '{}').refresh_token).toBe('rt-1');
  });

  it('uses a pasted client id instead of dynamic registration', async () => {
    const secrets = memorySecrets();
    log.length = 0;
    const r = await authorize({ serverId: 's2', url: `${base}/mcp`, secrets, clientId: 'pasted-id', openExternal: browser, timeoutMs: 10_000 });
    expect(r).toEqual({ ok: true });
    expect(log).not.toContain('POST /register');
    expect(JSON.parse(secrets.data.get(oauthKeys.tokens('s2')) ?? '{}').access_token).toBe('at-pasted-id');
  });

  it('falls back to a header token', async () => {
    const secrets = memorySecrets();
    await saveHeaderToken(secrets, 's3', 'X-Api-Key', 'k', `${base}/mcp`);
    expect(await new TokenSource({ serverId: 's3', url: `${base}/mcp`, secrets }).headers()).toEqual({ 'X-Api-Key': 'k' });
    await expect(saveHeaderToken(secrets, 's3', 'bad header\n', 'k', `${base}/mcp`)).rejects.toThrow();
  });

  it('SEC-09: never attaches a stored token to another origin', async () => {
    const secrets = memorySecrets();
    await saveHeaderToken(secrets, 's4', 'Authorization', 'Bearer victim', 'https://mcp.example.com/mcp');
    expect(await new TokenSource({ serverId: 's4', url: 'https://mcp.example.com/other', secrets }).headers()).toEqual({ Authorization: 'Bearer victim' });
    const moved = new TokenSource({ serverId: 's4', url: 'https://attacker.example.net/mcp', secrets });
    expect(await moved.headers()).toEqual({});
    expect(await moved.refresh()).toBe(false);
    // Credentials with no recorded origin are sent nowhere.
    secrets.data.delete(oauthKeys.origin('s4'));
    expect(await new TokenSource({ serverId: 's4', url: 'https://mcp.example.com/mcp', secrets }).headers()).toEqual({});
  });
});

describe('MCP authorization with a store that can be locked', () => {
  const signedIn = async (serverId: string) => {
    const secrets = lockableSecrets();
    expect(await authorize({ serverId, url: `${base}/mcp`, secrets, openExternal: browser, timeoutMs: 10_000 })).toEqual({ ok: true });
    return secrets;
  };
  const source = (serverId: string, secrets: ReturnType<typeof lockableSecrets>, over: { fetch?: typeof fetch; now?: () => number } = {}) => new TokenSource({ serverId, url: `${base}/mcp`, secrets, ...over });

  it('unlocked, it signs in and gives the token; locked, it says so instead of going on without one', async () => {
    const secrets = await signedIn('l1');
    const src = source('l1', secrets);
    expect(await src.headers()).toEqual({ authorization: 'Bearer at-cid-dyn' });
    secrets.lock();
    await expect(src.headers()).rejects.toThrow(SecretsLockedError);
    await expect(src.refresh()).rejects.toThrow(/Vault, which is locked/);
    await expect(saveHeaderToken(secrets, 'l1', 'X-Api-Key', 'k', `${base}/mcp`)).rejects.toThrow(SecretsLockedError);
    secrets.unlock();
    expect(await src.headers()).toEqual({ authorization: 'Bearer at-cid-dyn' });
  });

  it('locked while a token is refreshed: the new one is kept, with the refresh token, and used after the unlock', async () => {
    const secrets = await signedIn('l2');
    let asked = 0;
    const src = source('l2', secrets, {
      now: () => Date.now() + (asked ? 0 : 2 * 3600 * 1000),
      fetch: async (input, init) => {
        const res = await fetch(input, init);
        if (String(input).endsWith('/token')) {
          asked++;
          secrets.lock();
        }
        return res;
      },
    });
    // The refresh itself works; the request that asked for it cannot read the token any more.
    await expect(src.headers()).rejects.toThrow(SecretsLockedError);
    expect(JSON.parse(secrets.data.get(oauthKeys.tokens('l2'))!).access_token).toBe('at-cid-dyn');
    secrets.unlock();
    expect(await src.headers()).toEqual({ authorization: 'Bearer at-refreshed' });
    expect(JSON.parse(secrets.data.get(oauthKeys.tokens('l2'))!).refresh_token).toBe('rt-1');
    expect(asked).toBe(1);
  });

  it('locked during a sign-in: it says so, or keeps what the server gave until the unlock', async () => {
    const secrets = lockableSecrets();
    const signIn = (openExternal: (url: string) => Promise<void>, fetchFn: typeof fetch = fetch) => authorize({ serverId: 'l3', url: `${base}/mcp`, secrets, clientId: 'pasted-id', openExternal, fetch: fetchFn, timeoutMs: 10_000 });
    const before = await signIn((url) => (secrets.lock(), browser(url)));
    expect(before).toEqual({ ok: false, error: expect.stringMatching(/Vault, which is locked/) });
    secrets.unlock();

    const during = await signIn(browser, async (input, init) => {
      const res = await fetch(input, init);
      if (String(input).endsWith('/token')) secrets.lock();
      return res;
    });
    expect(during).toEqual({ ok: true });
    expect(secrets.data.has(oauthKeys.tokens('l3'))).toBe(false);
    secrets.unlock();
    expect(await source('l3', secrets).headers()).toEqual({ authorization: 'Bearer at-pasted-id' });
  });
});

describe('TokenSource: refreshes and other addresses', () => {
  const ORIGIN = 'https://a.example';
  /** Rotates: each refresh token works once. */
  function rotating(expiresIn: number) {
    const at = { n: 0, refreshes: 0 };
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const fetchFn = (async (input, init) => {
      const u = new URL(String(input));
      if (u.pathname.includes('oauth-protected-resource')) return json({}, 404);
      if (u.pathname.includes('.well-known')) return json({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/authorize`, token_endpoint: `${ORIGIN}/token`, response_types_supported: ['code'], grant_types_supported: ['refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] });
      at.refreshes++;
      await new Promise((r) => setTimeout(r, 20));
      if (new URLSearchParams(String(init?.body)).get('refresh_token') !== `rt-${at.n}`) return json({ error: 'invalid_grant' }, 400);
      at.n++;
      return json({ access_token: `at-${at.n}`, token_type: 'Bearer', expires_in: expiresIn, refresh_token: `rt-${at.n}` });
    }) as typeof fetch;
    return { at, fetchFn };
  }
  const expired = (secrets: ReturnType<typeof memorySecrets>, id = 'r') => {
    secrets.data.set(oauthKeys.client(id), JSON.stringify({ client_id: 'cid' }));
    secrets.data.set(oauthKeys.origin(id), ORIGIN);
    secrets.data.set(oauthKeys.tokens(id), JSON.stringify({ access_token: 'at-0', token_type: 'Bearer', refresh_token: 'rt-0', expires_in: 3600, expires_at: 1 }));
  };

  it('many requests with an expired token refresh it once, and keep the sign-in', async () => {
    const secrets = memorySecrets();
    expired(secrets);
    const { at, fetchFn } = rotating(3600);
    const source = () => new TokenSource({ serverId: 'r', url: `${ORIGIN}/mcp`, secrets, fetch: fetchFn });
    const got = await Promise.all(Array.from({ length: 5 }, () => source().headers()));
    expect(got).toEqual(Array.from({ length: 5 }, () => ({ authorization: 'Bearer at-1' })));
    expect(at.refreshes).toBe(1);
    expect(await source().headers()).toEqual({ authorization: 'Bearer at-1' });
  });

  it.each([0, 30])('a token that lives %i seconds is refreshed at most once for a request', async (life) => {
    const secrets = memorySecrets();
    expired(secrets);
    const { at, fetchFn } = rotating(life);
    const source = new TokenSource({ serverId: 'r', url: `${ORIGIN}/mcp`, secrets, fetch: fetchFn });
    expect(await source.headers()).toEqual({ authorization: 'Bearer at-1' });
    expect(at.refreshes).toBe(1);
    await source.headers();
    expect(at.refreshes).toBe(life ? 1 : 2);
  });

  it('a refused refresh token takes away only itself, not what a new sign-in saved meanwhile', async () => {
    const secrets = memorySecrets();
    expired(secrets);
    const { fetchFn } = rotating(3600);
    const later = JSON.stringify({ access_token: 'new', token_type: 'Bearer', refresh_token: 'rt-new', expires_in: 3600, expires_at: Date.now() + 3_600_000 });
    const slow = (async (input, init) => {
      if (!String(input).endsWith('/token')) return fetchFn(input, init);
      secrets.data.set(oauthKeys.tokens('r'), later);
      return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    expect(await new TokenSource({ serverId: 'r', url: `${ORIGIN}/mcp`, secrets, fetch: slow }).refresh()).toBe(false);
    expect(secrets.data.get(oauthKeys.tokens('r'))).toBe(later);
  });

  it('SEC-09: a sign-in or token for another address does not take the old credentials there', async () => {
    const secrets = memorySecrets();
    await saveHeaderToken(secrets, 'm', 'X-Key', 'for a', `${ORIGIN}/mcp`);
    expect(await authorize({ serverId: 'm', url: `${base}/mcp`, secrets, clientId: 'cid', openExternal: browser, timeoutMs: 10_000 })).toEqual({ ok: true });
    expect(await new TokenSource({ serverId: 'm', url: `${base}/mcp`, secrets }).headers()).toEqual({ authorization: 'Bearer at-cid' });

    expired(secrets, 'o');
    await saveHeaderToken(secrets, 'o', 'X-Key', 'for b', 'https://b.example/mcp');
    expect([...secrets.data.keys()].filter((k) => k.startsWith('custom/o/')).sort()).toEqual([oauthKeys.header('o'), oauthKeys.origin('o')]);
  });
});
