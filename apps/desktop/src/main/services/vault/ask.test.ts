import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Supervisor, type SettingsProvider } from '@oide/agent-core';
import { OideMcpServer, type VaultBackend } from '@oide/mcp-server';
import { AgentSummary, CliInfo, Settings, type AgentEvent, type AgentSpecInput, type PermissionMode, type VaultWait } from '@oide/protocol';
import { openDatabase, VaultStore } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { VaultAccess, type VaultAgent } from './access.js';
import { VaultAsks, type VaultAsksOptions } from './ask.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { VaultService } from './vault.js';

const PASS = 'correct horse battery staple';
const MARKER = 'MARKER-VALUE-7f3a';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const PUBLISH = { entry: 'npm publish token', command: 'npm publish --access public', reason: 'The last step of this card.' };

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function until<T>(fn: () => T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 10))) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

/** The Vault as core.ts puts it together, with one entry whose value is the marker. */
async function vaultWith(agent: (id: string) => VaultAgent | undefined, setWait: VaultAsksOptions['setWait'], stopped?: VaultAsksOptions['stopped']) {
  const db = openDatabase(':memory:');
  cleanups.push(() => db.close());
  const store = new VaultStore(db, { scryptCost: { N: 2 ** 10, r: 8, p: 1 } });
  const log = { warn: () => {} };
  const waited: unknown[] = [];
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent, projectName: (id) => (id === 'p1' ? 'Project one' : undefined), scheduleName: () => 'Nightly', changed: () => {}, log });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  entries.onRemoved((id) => access.entryRemoved(id));
  const asks: VaultAsks & Pick<VaultBackend, 'fetch'> = Object.assign(new VaultAsks({ store, vault, access, agent, setWait, wake: () => undefined, ...(stopped ? { stopped } : {}), log, waited: (id, w) => void waited.push([id, w.outcome, w.locked]) }), { fetch: () => Promise.reject(new Error('fetch.test.ts is for this')) });
  const make = async () => {
    await vault.create(PASS);
    return entries.add({ name: PUBLISH.entry, note: 'For releases', hosts: [], commands: ['npm publish'], value: { kind: 'token', token: MARKER } }).id;
  };
  const requests = () => access.listRequests(desktop);
  const answer = (decision: 'once' | 'session' | 'denied') => access.answer({ id: requests()[0]!.id, decision }, desktop);
  return { store, vault, access, entries, asks, make, requests, answer, waited };
}

/** Agents known to oIDE by spec only, calling the tools over HTTP as their CLIs do. */
async function overHttp(specs: Record<string, Partial<VaultAgent['spec']>>) {
  const waits: Record<string, VaultWait | undefined> = {};
  const t = await vaultWith((id) => specs[id] && { title: `Agent ${id}`, live: true, spec: { projectId: 'p1', ...specs[id] } }, (id, w) => void (waits[id] = w));
  // No role is told to the server here: main's own check must be enough.
  const mcp = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-vault-')), vault: t.asks });
  await mcp.start();
  cleanups.push(() => mcp.close());
  const connect = async (id: string) => {
    const { url, secret } = await mcp.registerAgent(id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId: 'p1' });
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
    const call = async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
      const r = (await client.callTool({ name, arguments: args }, undefined, signal ? { signal } : undefined)) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: r.content[0]!.text, isError: r.isError === true };
    };
    const tools = async () => (await client.listTools()).tools.map((x) => x.name).filter((n) => n.startsWith('vault_'));
    return { call, tools };
  };
  return { ...t, waits, connect };
}

const RESEARCH = { purpose: 'research' } as const;
const PLANNER = { boardPlan: true } as const;

describe('who gets the tools', () => {
  const ROLES: Record<string, Partial<VaultAgent['spec']>> = {
    orchestrator: { kind: 'orchestrator' },
    reviewer: { reviewOf: 'builder' },
    triage: { boardTriage: true },
    'video-export': { purpose: 'video-export' },
  };

  it.each(Object.keys(ROLES))('%s can neither see nor call them', async (role) => {
    const t = await overHttp(ROLES);
    await t.make();
    const { tools, call } = await t.connect(role);
    expect(await tools()).toEqual([]);
    for (const r of [await call('vault_list'), await call('vault_ask', PUBLISH)]) {
      expect(r).toEqual({ text: expect.stringContaining('The Vault is not available to you.'), isError: true });
    }
    expect(t.requests()).toEqual([]);
  });

  it('an ordinary, an Autopilot, a scheduled, a research and a planning agent do, once there is a Vault, locked or not', async () => {
    const specs = { a: {}, auto: { autopilot: { boardId: 'b1', cardId: 'c1', cardTitle: 'Publish' } }, sched: { schedule: 's1' }, research: RESEARCH, planner: PLANNER };
    const t = await overHttp(specs as never);
    const agents = await Promise.all(Object.keys(specs).map((id) => t.connect(id)));
    for (const { tools } of agents) expect(await tools()).toEqual([]);
    expect((await agents[0]!.call('vault_ask', PUBLISH)).isError).toBe(true);
    await t.make();
    for (const { tools } of agents) expect(await tools()).toEqual(['vault_list', 'vault_ask', 'vault_fetch']);
    t.vault.lock();
    for (const { tools } of agents) expect(await tools()).toEqual(['vault_list', 'vault_ask', 'vault_fetch']);
  });
});

describe('asking', () => {
  it('no answer holds the value: list, allow, deny and locked', async () => {
    const t = await overHttp({ a: {} });
    const id = await t.make();
    const { call } = await t.connect('a');
    const answers: string[] = [];
    const said = async (r: ReturnType<typeof call>) => {
      const { text } = await r;
      answers.push(text);
      return text;
    };
    expect(JSON.parse(await said(call('vault_list')))).toEqual({ entries: [{ id, name: PUBLISH.entry, note: 'For releases', kind: 'token', commands: ['npm publish'] }] });

    const denied = call('vault_ask', PUBLISH);
    await until(() => t.requests().length, 'the request');
    await t.answer('denied');
    // The words of the design (approve.html › After Deny).
    expect(await said(denied)).toBe('npm publish token was denied. Do not ask for the same thing again. Carry on without it, or say what is blocked.');

    const allowed = call('vault_ask', { ...PUBLISH, entry: id });
    await until(() => t.requests().length, 'the request');
    await t.answer('session');
    expect(await said(allowed)).toContain('You can use npm publish token for npm publish --access public, for the rest of this session.');
    expect(await said(call('vault_ask', PUBLISH))).toContain('for the rest of this session');

    t.vault.lock();
    expect(await said(call('vault_list'))).toBe('The Vault is locked.');
    const whileLocked = call('vault_ask', PUBLISH);
    await until(() => t.waits.a?.locked, 'the wait for the unlock');
    await t.vault.unlock(PASS);
    expect(await said(whileLocked)).toContain('You can use');

    await said(call('vault_ask', { ...PUBLISH, entry: 'nothing' }));
    await said(call('vault_ask', { ...PUBLISH, command: 'npm publish\nother' }));
    expect(answers).toHaveLength(8);
    expect(answers.join('\n')).not.toContain(MARKER);
  });

  it('an allowed once is kept for the use that follows, for that agent and use only', async () => {
    const t = await overHttp({ a: {}, b: {} });
    const entry = await t.make();
    const { call } = await t.connect('a');
    const asked = call('vault_ask', PUBLISH);
    await until(() => t.requests().length, 'the request');
    await t.answer('once');
    expect((await asked).text).toContain(', once.');
    expect((await call('vault_ask', PUBLISH)).text).toContain(', once.');
    const use = (agent: string) => t.access.request({ agent, entry, use: { command: PUBLISH.command }, reason: 'Now' }).state;
    expect([use('b'), use('a'), use('a')]).toEqual(['waiting', 'allowed', 'waiting']);
  });

  it('who asks comes from oIDE, whatever the agent writes', async () => {
    const t = await overHttp({ auto: { autopilot: { boardId: 'b1', cardId: 'c1', cardTitle: 'Publish' } as never }, a: {} });
    await t.make();
    const { call } = await t.connect('auto');
    void call('vault_ask', { ...PUBLISH, agent: 'a', project: 'p2', startedBy: 'person' }).catch(() => {});
    const [r] = await until(() => t.requests().length ? t.requests() : undefined, 'the request');
    expect(r).toMatchObject({ agent: { id: 'auto', name: 'Agent auto' }, project: { id: 'p1' }, work: { kind: 'card', id: 'c1', name: 'Publish' }, startedBy: { kind: 'autopilot' }, unattended: true, reason: PUBLISH.reason });
  });

  it('a dropped call leaves the request open, and an answer after that is there for the next use', async () => {
    const t = await overHttp({ a: {} });
    const entry = await t.make();
    const { call } = await t.connect('a');
    const drop = new AbortController();
    const dropped = call('vault_ask', PUBLISH, drop.signal).catch(() => 'dropped');
    const [request] = await until(() => t.requests().length ? t.requests() : undefined, 'the request');
    expect(t.waits.a).toEqual({ since: expect.any(Number), locked: false, requestId: request!.id });
    drop.abort();
    expect(await dropped).toBe('dropped');
    await until(() => t.waits.a?.noAnswer, 'the end of the call');
    expect(t.requests().map((r) => r.id)).toEqual([request!.id]);
    await t.answer('once');
    expect(t.waits.a).toBeUndefined();
    expect(t.access.request({ agent: 'a', entry, use: { command: PUBLISH.command }, reason: 'Now' }).state).toBe('allowed');
    expect(t.waited).toEqual([['a', 'dropped', false]]);
  });

  it('a call made while locked asks after the unlock; a lock meanwhile keeps the request and shows', async () => {
    const t = await overHttp({ a: {} });
    await t.make();
    t.vault.lock();
    const { call } = await t.connect('a');
    const asked = call('vault_ask', PUBLISH);
    await until(() => t.waits.a, 'the wait');
    expect(t.waits.a).toEqual({ since: expect.any(Number), locked: true });
    // Who waits and why, for the locked screen: never for which entry.
    expect(t.asks.reasons()).toEqual([{ agent: 'a', reason: PUBLISH.reason }]);
    await t.vault.unlock(PASS);
    const requestId = await until(() => t.waits.a?.requestId, 'the request');
    expect(t.waits.a).toMatchObject({ locked: false });
    t.vault.lock();
    expect(t.waits.a).toMatchObject({ locked: true, requestId });
    await t.vault.unlock(PASS);
    await t.answer('once');
    expect((await asked).isError).toBe(false);
    expect(t.waits.a).toBeUndefined();
    expect(t.waited).toEqual([['a', 'allowed', true]]);
    expect(t.asks.reasons()).toEqual([]);
  });

  it.each([['research', RESEARCH], ['planning', PLANNER]])('a %s agent waits for the person like the others, and gets nothing after a no', async (_who, spec) => {
    const t = await overHttp({ r: spec });
    const entry = await t.make();
    const { call } = await t.connect('r');
    let over = false;
    const asked = call('vault_ask', PUBLISH).finally(() => (over = true));
    await until(() => t.requests().length, 'the request');
    expect(t.requests()).toMatchObject([{ agent: { id: 'r' }, reason: PUBLISH.reason }]);
    await new Promise((r) => setTimeout(r, 100));
    expect(over).toBe(false);
    await t.answer('denied');
    expect(await asked).toEqual({ text: expect.stringContaining('npm publish token was denied.'), isError: true });
    expect(t.requests()).toEqual([]);
    expect(t.access.isAllowed({ agent: 'r', entry, use: { command: PUBLISH.command }, reason: PUBLISH.reason })).toBe(false);
  });

  it('a call a research agent made while locked carries on after the unlock, in the same session', async () => {
    const t = await overHttp({ r: RESEARCH });
    await t.make();
    t.vault.lock();
    const { call, tools } = await t.connect('r');
    expect(await tools()).toEqual(['vault_list', 'vault_ask', 'vault_fetch']);
    const asked = call('vault_ask', PUBLISH);
    await until(() => t.waits.r?.locked, 'the wait');
    expect(() => t.requests()).toThrow();
    await t.vault.unlock(PASS);
    await until(() => t.waits.r?.requestId, 'the request');
    await t.answer('session');
    expect(await asked).toEqual({ text: expect.stringContaining('You can use npm publish token'), isError: false });
    expect(t.waits.r).toBeUndefined();
    // The same connection goes on.
    expect((await call('vault_ask', PUBLISH)).isError).toBe(false);
  });

  it('a planning agent is told at once that it cannot log in with an SSH key yet, and nobody is asked', async () => {
    const t = await overHttp({ p: PLANNER, a: {} });
    await t.make();
    const { id } = t.entries.makeSshKey({ name: 'Deploy key', note: '', hosts: ['github.com'] });
    const SSH = { entry: 'Deploy key', host: 'github.com', reason: 'To look at the server.' };
    const refused = { text: expect.stringMatching(/You cannot log in over SSH yet: .*The user was not asked\./), isError: true };
    const { call } = await t.connect('p');
    const answer = await call('vault_ask', SSH);
    expect(answer).toEqual(refused);
    expect(answer.text).not.toMatch(/just work|before there was a Vault/);
    // Also with access: that of its project, or its own.
    await t.access.give({ how: 'session', entry: id, agent: 'p' }, desktop);
    expect(await call('vault_ask', SSH)).toEqual(refused);
    expect(t.requests()).toEqual([]);
    expect(t.waits.p).toBeUndefined();

    // While locked nothing can be looked up: it hears so right after the unlock.
    t.vault.lock();
    const asked = call('vault_ask', SSH);
    await until(() => t.waits.p?.locked, 'the wait');
    await t.vault.unlock(PASS);
    expect(await asked).toEqual(refused);
    expect(t.requests()).toEqual([]);
    expect(t.waits.p).toBeUndefined();

    // Any other agent is asked about as before.
    void (await t.connect('a')).call('vault_ask', SSH).catch(() => {});
    await until(() => t.requests().length, 'the request');
    expect(t.requests()).toMatchObject([{ agent: { id: 'a' } }]);
  });

  it('says so when the entry is removed, is not there, or has the name of another', async () => {
    const t = await overHttp({ a: {} });
    const id = await t.make();
    const { call } = await t.connect('a');
    const asked = call('vault_ask', PUBLISH);
    await until(() => t.requests().length, 'the request');
    t.entries.remove(id);
    expect(await asked).toEqual({ text: expect.stringContaining('npm publish token was removed from the Vault'), isError: true });
    expect((await call('vault_ask', PUBLISH)).text).toContain('no such entry');
    for (let i = 0; i < 2; i++) t.entries.add({ name: PUBLISH.entry, note: '', hosts: [], commands: ['npm publish'], value: { kind: 'token', token: MARKER } });
    expect((await call('vault_ask', PUBLISH)).text).toContain('Several entries have that name');
  });
});

describe('a fake agent on the real supervisor', () => {
  async function agentIn(mode: PermissionMode) {
    const settings = Settings.parse({ claude: { allowBypass: true }, models: {}, agents: { maxRunning: 1, notifications: {} }, permissions: {}, ui: {} });
    const cli = CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} });
    const late: { sup?: Supervisor } = {};
    const t = await vaultWith(
      (id) => {
        const [s, spec] = [late.sup?.get(id), late.sup?.spec(id)];
        return s && spec && { title: s.title, spec, live: true };
      },
      (id, w) => late.sup?.setVaultWait(id, w),
      (id) => late.sup?.get(id)?.status === 'stopped',
    );
    await t.make();
    const mcp = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-vault-')), vault: t.asks });
    await mcp.start();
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
    const goal = `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__vault_ask] [fake-args:${JSON.stringify(PUBLISH)}]`;
    const spec: AgentSpecInput = { projectId: 'p1', title: 'Publish', goal, mode, strategy: { kind: 'single', lead: { model: 'sonnet' } } };
    const [a] = await sup.spawn(spec);
    return { ...t, sup, mcp, events, spec, id: a!.id, get: () => sup.get(a!.id)! };
  }

  it.each(['default', 'auto', 'bypassPermissions'] as const)('in %s mode it waits for the answer, with no permission prompt', { timeout: 30_000 }, async (mode) => {
    const h = await agentIn(mode);
    await until(() => h.get().vaultWait?.requestId, 'the request');
    expect(AgentSummary.parse(h.get())).toMatchObject({ mode, status: 'needs-permission', vaultWait: { locked: false, requestId: h.requests()[0]!.id } });
    expect(h.mcp.pendingRequests()).toEqual([]);
    // It holds its running slot, and a message to it does not hide the wait.
    const [second] = await h.sup.spawn({ ...h.spec, goal: '[fake-scenario:basic] Hello' });
    h.sup.send(h.id, { kind: 'text', text: 'Still there?' });
    await new Promise((r) => setTimeout(r, 300));
    expect(h.get().status).toBe('needs-permission');
    expect(h.sup.get(second!.id)!.status).toBe('queued');
    expect(h.events.some((e) => e.type === 'tool-result' && JSON.stringify(e).includes('You can use'))).toBe(false);

    await h.answer('once');
    await until(() => h.events.some((e) => e.type === 'tool-result' && JSON.stringify(e).includes('You can use npm publish token')), 'the answer in the transcript');
    expect(h.get().vaultWait).toBeUndefined();
    expect(h.events.some((e) => e.type === 'permission-request')).toBe(false);
    expect(JSON.stringify(h.events)).not.toContain(MARKER);
    // The slot goes to the next one once the turn is over.
    await until(() => h.sup.get(second!.id)!.status !== 'queued', 'the second agent');
  });

  it('a stopped agent no longer waits, and its request stays open', { timeout: 30_000 }, async () => {
    const h = await agentIn('auto');
    await until(() => h.get().vaultWait?.requestId, 'the request');
    await h.sup.stop(h.id);
    await until(() => !h.get().vaultWait, 'the end of the wait');
    expect(h.get().status).toBe('stopped');
    expect(h.requests()).toHaveLength(1);
  });
});
