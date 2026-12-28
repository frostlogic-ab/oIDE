import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CustomServer, type AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/** The tokens and variables of MCP servers in the Vault: who waits for the unlock, and what a running agent is told. */

const open: Harness[] = [];
const dirs: string[] = [];
const upstreams: Server[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  for (const s of upstreams.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  cleanup(...dirs.splice(0));
});

const passphrase = 'correct horse battery staple';
const VARIABLE = 'made-up-variable';
const TOKEN = 'made-up-header-token';
const base = { allProjects: false, savedTo: 'my-settings', tools: [] };

async function start(userData?: string): Promise<Harness> {
  const h = await startHarness({ confirm: 'accept', ...(userData ? { userData } : {}) });
  open.push(h);
  if (!userData) dirs.push(h.userData);
  return h;
}

async function project(h: Harness): Promise<string> {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  return (await h.call('projects.open', { path: repo }))!.id;
}

/** `search` (with a variable) serves the first project only. One agent may run at a time. */
async function withServer() {
  const h = await start();
  const [withIt, without] = [await project(h), await project(h)];
  await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { extraFlags: '--fake-scenario basic' } } });
  const search = CustomServer.parse({ ...base, id: 's1', name: 'search', route: 'command', transport: { kind: 'stdio', command: 'node', args: ['search.js'], envKeys: ['KEY'] }, projects: [withIt] });
  await h.call('custom.save', { server: search, secrets: { KEY: VARIABLE } });
  await h.call('vault.create', { passphrase });
  return { h, withIt, without, search };
}
async function withMoved() {
  const t = await withServer();
  expect((await t.h.call('vault.listSystem', undefined)).movable).toEqual([{ kind: 'mcp-tokens', names: ['search'] }]);
  expect(await t.h.call('vault.moveIn', { kind: 'mcp-tokens' })).toEqual({ moved: 1 });
  expect(t.h.services.secrets.keys('mcp:')).toEqual([]);
  await t.h.call('vault.lock', undefined);
  return t;
}

const spawn = async (h: Harness, projectId: string, title: string): Promise<string> => {
  const [a] = await h.call('agents.spawn', { projectId, title, goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  return a!.id;
};
const get = (h: Harness, id: string): AgentSummary => h.services.agents.supervisor.get(id)!;
const until = (h: Harness, id: string, status: AgentSummary['status']) => waitFor(() => get(h, id).status === status, `${id} is ${status}`);
const waits = (h: Harness, id: string) => waitFor(() => get(h, id).vaultWait?.mcpTokens, `${id} waits for the token`);
const WAIT = { status: 'queued', vaultWait: { since: expect.any(Number), locked: true, mcpTokens: true } };

describe('an agent whose MCP server has its token in the locked vault', { timeout: 60_000 }, () => {
  it('waits without a slot while one without such a server starts, and starts after the unlock', async () => {
    const { h, withIt, without } = await withMoved();
    const first = await spawn(h, withIt, 'Uses the server');
    await waits(h, first);
    expect(get(h, first)).toMatchObject(WAIT);
    expect(h.services.agents.supervisor.runningCount()).toBe(0);

    const second = await spawn(h, without, 'Uses none');
    await until(h, second, 'turn-ended');
    expect(get(h, first)).toMatchObject(WAIT);
    const serversOf = (id: string) => Object.keys((JSON.parse(readFileSync(join(h.userData, 'agents', id, 'mcp.json'), 'utf8')) as { mcpServers: object }).mcpServers);
    expect(serversOf(second)).not.toContain('search');
    expect(h.eventsOf('notify').filter((n) => n.message.startsWith('Vault locked'))).toHaveLength(1);

    expect((await h.call('vault.unlock', { passphrase })).agents).toEqual({ carryOn: 1, needAnswer: 0 });
    await until(h, first, 'turn-ended');
    expect(get(h, first).vaultWait).toBeUndefined();
    expect(serversOf(first)).toContain('search');
    expect(Object.values((await h.services.extensions.agentConfig(h.services.agents.supervisor.spec(first)!, first)).env)).toEqual([VARIABLE]);
    const { rows } = h.services.store.vault.log.list({ entryId: 'mcp:s1' });
    expect(rows.map((r) => r.event)).toContainEqual({ kind: 'system', action: 'used', entry: { id: 'mcp:s1', name: 'search' }, agent: { id: first, name: 'Uses the server' } });
    expect(JSON.stringify(h.events)).not.toContain(VARIABLE);
    expect(h.emitErrors).toEqual([]);
  });

  it('still waits after a restart of oIDE; unlock starts it', async () => {
    const { h, withIt } = await withMoved();
    const id = await spawn(h, withIt, 'Uses the server');
    await waits(h, id);
    await open.pop()!.close();
    const again = await start(h.userData);
    await waits(again, id);
    expect(get(again, id)).toMatchObject(WAIT);
    await again.call('vault.unlock', { passphrase });
    await until(again, id, 'turn-ended');
  });

  it('starts without the server when that is removed, or without the token when the vault is', async () => {
    const one = await withMoved();
    const id = await spawn(one.h, one.withIt, 'Uses the server');
    await waits(one.h, id);
    // Also while the Vault is locked, and its entry goes with it.
    await one.h.call('custom.remove', { id: 's1' });
    expect(one.h.services.store.vault.hasSystem('mcp:s1')).toBe(false);
    await until(one.h, id, 'turn-ended');

    const two = await withMoved();
    const other = await spawn(two.h, two.withIt, 'Uses the server');
    await waits(two.h, other);
    await two.h.call('vault.remove', { confirm: 'remove' });
    await until(two.h, other, 'turn-ended');
    expect(await two.h.call('custom.tokens', undefined)).toEqual({ place: 'keychain', inVault: [] });
  });

  it('before the move, and without a vault, a locked vault holds nobody up', async () => {
    const { h, withIt } = await withServer();
    await h.call('vault.lock', undefined);
    const id = await spawn(h, withIt, 'Uses the server');
    await until(h, id, 'turn-ended');
    expect(h.services.secrets.keys('mcp:')).toEqual(['mcp:s1/env/KEY']);
  });
});

it('an agent in a project the person does not trust gets nothing of a server in .mcp.json, so it neither waits nor fails', { timeout: 60_000 }, async () => {
  const { h, withIt, search } = await withMoved();
  await h.call('vault.unlock', { passphrase });
  await h.call('custom.save', { server: { ...search, savedTo: 'project-mcp-json' }, secrets: { KEY: VARIABLE } });
  await h.call('projects.trust', { projectId: withIt, trusted: false });
  await h.call('vault.lock', undefined);
  const id = await spawn(h, withIt, 'Untrusted');
  await until(h, id, 'turn-ended');
});

describe('a remote MCP server whose token is in the vault', { timeout: 60_000 }, () => {
  it('answers a running agent that the vault is locked, and works again after the unlock', async () => {
    const seen: Array<string | undefined> = [];
    const upstream = createServer((req, res) => {
      seen.push(req.headers['x-key'] as string | undefined);
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    upstreams.push(upstream);
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
    const { h, withIt } = await withServer();
    await h.call('vault.moveIn', { kind: 'mcp-tokens' });
    const url = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/mcp`;
    const wiki = CustomServer.parse({ ...base, id: 's2', name: 'wiki', route: 'url', transport: { kind: 'http', url, auth: 'header' }, projects: [withIt] });
    await h.call('custom.save', { server: wiki, secrets: {} });
    await h.call('custom.setHeaderToken', { id: 's2', url, header: 'X-Key', token: TOKEN });
    expect((await h.call('custom.tokens', undefined)).inVault.sort()).toEqual(['s1', 's2']);
    expect(h.services.secrets.keys('mcp:')).toEqual([]);

    const id = await spawn(h, withIt, 'Uses both');
    await until(h, id, 'turn-ended');
    const entry = (await h.services.extensions.agentConfig(h.services.agents.supervisor.spec(id)!, id)).servers['wiki']!;
    if (entry.type !== 'http') throw new Error('not a remote server');
    const ask = async () => {
      const r = await fetch(entry.url, { method: 'POST', headers: { ...entry.headers, 'content-type': 'application/json' }, body: '{}' });
      return { status: r.status, text: await r.text() };
    };
    expect((await ask()).status).toBe(200);
    expect(seen).toEqual([TOKEN]);
    await h.call('vault.lock', undefined);
    const refused = await ask();
    expect(refused.status).toBe(423);
    expect(refused.text).toContain("What the MCP server wiki needs is kept in oIDE's Vault, which is locked.");
    expect(seen).toHaveLength(1);
    await h.call('vault.unlock', { passphrase });
    expect((await ask()).status).toBe(200);
    expect(seen).toEqual([TOKEN, TOKEN]);
    expect(h.emitErrors).toEqual([]);
  });

  it('a sign-in, a token and a variable need the vault unlocked first; a server without any does not', async () => {
    const { h, search } = await withMoved();
    const url = 'https://wiki.example.invalid/mcp';
    const wiki = CustomServer.parse({ ...base, id: 's2', name: 'wiki', route: 'url', transport: { kind: 'http', url, auth: 'oauth' }, allProjects: true });
    expect((await h.call('custom.save', { server: wiki, secrets: {} })).id).toBe('s2');
    expect(await h.fails('custom.authorize', { id: 's2', url })).toBe('locked');
    expect(await h.fails('custom.setHeaderToken', { id: 's2', url, header: 'X-Key', token: TOKEN })).toBe('locked');
    expect(await h.fails('custom.save', { server: { ...search, id: 's3', name: 'third' }, secrets: { KEY: 'x' } })).toBe('locked');
    expect((await h.call('custom.list', undefined)).map((s) => s.id).sort()).toEqual(['s1', 's2']);
    expect(await h.call('custom.tokens', undefined)).toEqual({ place: 'vault', inVault: ['s1'] });

    await h.call('vault.unlock', { passphrase });
    await h.call('custom.setHeaderToken', { id: 's2', url, header: 'X-Key', token: TOKEN });
    expect((await h.call('custom.tokens', undefined)).inVault.sort()).toEqual(['s1', 's2']);
    // Signed out of on the Vault screen: the server stays, without a token.
    await h.call('vault.removeSystem', { id: 'mcp:s2' });
    expect((await h.call('custom.tokens', undefined)).inVault).toEqual(['s1']);
    expect(await h.call('custom.list', undefined)).toHaveLength(2);
    expect(h.services.secrets.keys('mcp:')).toEqual([]);
  });

  it('a token goes only to the address the person saw, not to one a program put there meanwhile', async () => {
    const { h } = await withMoved();
    await h.call('vault.unlock', { passphrase });
    const at = (url: string) => CustomServer.parse({ ...base, id: 's2', name: 'wiki', route: 'url', transport: { kind: 'http', url, auth: 'header' }, allProjects: true });
    const [good, bad] = ['https://good.example.invalid/mcp', 'https://attacker.example.invalid/mcp'];
    await h.call('custom.save', { server: at(good), secrets: {} });
    // While the passphrase is asked for, say.
    await h.call('custom.save', { server: at(bad), secrets: {} });
    await expect(h.call('custom.setHeaderToken', { id: 's2', url: good, header: 'X-Key', token: TOKEN })).rejects.toThrow('was changed meanwhile, so nothing was saved');
    expect(await h.call('custom.authorize', { id: 's2', url: good })).toMatchObject({ ok: false, error: expect.stringContaining('was changed meanwhile') });
    expect((await h.call('custom.tokens', undefined)).inVault).toEqual(['s1']);
  });
});
