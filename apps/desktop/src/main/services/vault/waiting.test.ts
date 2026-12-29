import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { oideNoticeText, Supervisor, type RestoreEntry, type SettingsProvider } from '@oide/agent-core';
import { formatVaultAnswer, OideMcpServer } from '@oide/mcp-server';
import { AgentSpec, AgentSummary, CliInfo, OideNoticeMessage, Settings, VAULT_ANSWER_WAIT_MS, VaultRequest, VaultUnlocked, VaultWait, waitsOnVault, type AgentEvent, type AgentSpecInput, type Project, type VaultHostKey, type VaultLogEvent, type VaultUse, type VaultNotice, type VaultNotWoken } from '@oide/protocol';
import { defaultSettings, openDatabase, openStore, VaultStore, type Database } from '@oide/store';
import type { InvokeMeta } from '../../ipc/router.js';
import { AgentsService } from '../agents.js';
import { VaultAccess, type VaultAgent } from './access.js';
import { VaultAsks } from './ask.js';
import { VaultEntries } from './entries.js';
import { VaultPerson } from './person.js';
import { VaultService } from './vault.js';
import { VaultWaitNotices } from './wait-notices.js';

const PASS = 'correct horse battery staple';
const desktop: InvokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };
const FAKE_CLAUDE = fileURLToPath(new URL('../../../../../../tools/fake-claude/bin/fake-claude.mjs', import.meta.url));
const NPM = 'npm publish token';
const PUBLISH = { command: 'npm publish --access public' };
const REASON = 'The last step of this card.';
const START = 1_800_000_000_000;

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Time stands still until `pass`. */
function fakeClock() {
  let now = START;
  const timers = new Set<{ at: number; fn: () => void }>();
  return {
    now: () => now,
    after: (ms: number, fn: () => void) => {
      const t = { at: now + ms, fn };
      timers.add(t);
      return () => void timers.delete(t);
    },
    pass(ms: number) {
      now += ms;
      for (const t of [...timers].filter((x) => x.at <= now)) {
        timers.delete(t);
        t.fn();
      }
    },
    timers,
  };
}

interface Hooks {
  agent: (id: string) => VaultAgent | undefined;
  setWait: (id: string, wait: VaultWait | undefined) => void;
  wake: (id: string, msg: VaultNotice) => VaultNotWoken | undefined;
  stopped?: (id: string) => boolean;
  prepareSsh?: (agent: string, entry: string, use: VaultUse) => Promise<VaultHostKey[] | undefined>;
}

/** The Vault as core.ts puts it together, on a database that outlives it. */
function vaultOn(d: Database, clock: ReturnType<typeof fakeClock>, hooks: Hooks) {
  const { now } = clock;
  const store = new VaultStore(d, { scryptCost: { N: 2 ** 10, r: 8, p: 1 }, now });
  const log = { warn: () => {} };
  const told: Array<{ what: string; why: string | undefined; ms: number }> = [];
  const noted: Array<[string, string | undefined]> = [];
  const vault: VaultService = new VaultService({ store, changed: () => asks.vaultChanged(), log, now });
  const person = new VaultPerson({ vault, web: false });
  const access = new VaultAccess({ store, person, agent: hooks.agent, projectName: (id) => `Project ${id}`, scheduleName: () => 'Nightly', changed: () => {}, log, now });
  const entries = new VaultEntries({ store, person, changed: () => {} });
  entries.onRemoved((id) => access.entryRemoved(id));
  const asks: VaultAsks = new VaultAsks({
    store,
    vault,
    access,
    ...hooks,
    log,
    noAnswer: (id, name) => void noted.push([id, name]),
    told: (_id, t) => void told.push(t),
    now,
    after: clock.after,
  });
  const requests = () => access.listRequests(desktop).map((r) => VaultRequest.parse(r));
  return {
    d,
    store,
    vault,
    access,
    entries,
    asks,
    told,
    noted,
    requests,
    /** As the `vault.unlock` command does it. */
    unlock: async () => VaultUnlocked.parse(asks.unlocked(await vault.unlock(PASS))).agents,
    answer: (agent: string, decision: 'once' | 'session' | 'denied') => access.answer({ id: requests().find((r) => r.agent.id === agent)!.id, decision }, desktop),
    rows: () =>
      store.log
        .list({ limit: 200 })
        .rows.map((r) => r.event)
        .filter((e): e is Extract<VaultLogEvent, { kind: 'access' }> => e.kind === 'access'),
  };
}

/** Agents known by their spec only. `held`: why one may not be woken. `waited` runs after each change of what one waits for. */
async function setup(more: Pick<Hooks, 'prepareSsh'> = {}, waited = () => {}) {
  const clock = fakeClock();
  const agents = new Map<string, VaultAgent>();
  const add = (id: string, projectId = 'p1') => agents.set(id, { title: `Agent ${id}`, live: true, spec: { projectId } });
  for (const id of ['a', 'b', 'c']) add(id);
  const waits = new Map<string, VaultWait>();
  const sent: Array<{ agent: string; msg: VaultNotice }> = [];
  const held = new Map<string, VaultNotWoken>();
  const hooks: Hooks = {
    agent: (id) => agents.get(id),
    setWait: (id, w) => {
      if (w) waits.set(id, VaultWait.parse(w));
      else waits.delete(id);
      waited();
    },
    wake: (agent, msg) => {
      const why = held.get(agent);
      if (!why) sent.push({ agent, msg: OideNoticeMessage.parse(msg) as VaultNotice });
      return why;
    },
    stopped: (id) => held.get(id) === 'stopped',
    ...more,
  };
  const dir = mkdtempSync(join(tmpdir(), 'oide-vault-wait-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const d = openDatabase(':memory:', { backupDir: dir });
  cleanups.push(() => d.close());
  const t = vaultOn(d, clock, hooks);
  await t.vault.create(PASS);
  const entry = t.entries.add({ name: NPM, note: '', hosts: [], commands: ['npm publish'], value: { kind: 'token', token: 'the-value' } }).id;
  type Vault = ReturnType<typeof vaultOn>;
  const ask = (agent: string, v: Vault = t, use: { host: string } | { command: string } = PUBLISH, signal?: AbortSignal) => v.asks.ask({ agentId: agent }, { entry: NPM, use, reason: REASON }, signal);
  /** Asks, and waits until the call has told the agent to go on. */
  const askInVain = async (agent: string, v: Vault = t) => {
    const asked = ask(agent, v);
    await Promise.resolve();
    clock.pass(VAULT_ANSWER_WAIT_MS);
    return asked;
  };
  const texts = () => sent.map((s) => `${s.agent}: ${oideNoticeText(s.msg).replace(/^\[[^\]]*\] /, '')}`);
  /** oIDE stops and starts: the database and what the agents' summaries say stay. */
  const restart = () => {
    t.vault.dispose();
    const next = vaultOn(d, clock, hooks);
    const summaries = [...waits].map(([id, w]) => ({ id, vaultWait: w }));
    next.asks.restore(summaries);
    return next;
  };
  return { ...t, clock, agents, add, waits, sent, held, entry, ask, askInVain, texts, restart };
}

describe('a call without an answer', () => {
  it('returns after 10 minutes and not before; the request stays open, and the log says so once', async () => {
    const t = await setup();
    let over = false;
    const asked = t.ask('a').finally(() => (over = true));
    t.clock.pass(VAULT_ANSWER_WAIT_MS - 1);
    await new Promise((r) => setImmediate(r));
    expect(over).toBe(false);
    const [request] = t.requests();
    expect(t.waits.get('a')).toEqual({ since: START, locked: false, requestId: request!.id });

    t.clock.pass(1);
    const answer = await asked;
    expect(answer).toEqual({ outcome: 'no-answer', name: NPM });
    // The words of the design (waiting.html › After 10 minutes without an answer).
    expect(formatVaultAnswer(answer)).toEqual({
      text: 'There is no answer yet for npm publish token. Carry on with work that does not need it. If nothing is left, end your turn and say what is blocked. The request stays open, and I will tell you when it is answered.',
      isError: true,
    });
    expect(t.requests()).toEqual([request]);
    expect(t.waits.get('a')).toEqual({ since: START, locked: false, requestId: request!.id, noAnswer: true });
    expect(t.noted).toEqual([['a', NPM]]);
    expect(t.sent).toEqual([]);

    // Asked again, it is the same request, and one row in the log is enough.
    await t.askInVain('a');
    expect(t.requests()).toEqual([request]);
    expect(t.rows().filter((r) => r.decision === 'no-answer')).toEqual([expect.objectContaining({ agent: { id: 'a', name: 'Agent a' }, reason: REASON, target: PUBLISH, stillOpen: true })]);
  });

  it('is the same while the Vault is locked, and names no entry in the log', async () => {
    const t = await setup();
    t.vault.lock();
    const answer = await t.askInVain('a');
    expect(answer).toEqual({ outcome: 'no-answer' });
    expect(formatVaultAnswer(answer).text).toBe('The Vault is still locked. Carry on with work that does not need it. If nothing is left, end your turn and say what is blocked. I will tell you when it is unlocked.');
    expect(t.waits.get('a')).toEqual({ since: START, locked: true, noAnswer: true });
    await t.unlock();
    const row = t.rows().find((r) => r.decision === 'no-answer');
    expect(row).toMatchObject({ agent: { id: 'a' }, target: PUBLISH, stillOpen: true });
    expect(row).not.toHaveProperty('entry');
  });

  it('an answer in time ends the call, its timer and the wait, with no message', async () => {
    const t = await setup();
    const asked = t.ask('a');
    await t.answer('a', 'once');
    expect(await asked).toMatchObject({ outcome: 'allowed', how: 'once' });
    expect([t.sent, t.waits.size, t.clock.timers.size]).toEqual([[], 0, 0]);
  });
});

describe('the answer that comes later is one message', () => {
  it.each([
    ['once', 'You can use npm publish token now, once, for npm publish --access public. Carry on where you stopped.'],
    ['session', 'You can use npm publish token now, for the rest of this session, for npm publish --access public. Carry on where you stopped.'],
    ['denied', 'npm publish token was denied. Do not ask for the same thing again. Carry on without it, or say what is blocked.'],
  ] as const)('%s', async (decision, text) => {
    const t = await setup();
    await t.askInVain('a');
    t.clock.pass(60_000);
    const { request } = await t.answer('a', decision);
    expect(request).not.toHaveProperty('untold');
    expect(t.texts()).toEqual([`a: ${text}`]);
    expect(t.told).toEqual([{ what: decision === 'denied' ? 'vault-denied' : 'vault-allowed', why: undefined, ms: VAULT_ANSWER_WAIT_MS + 60_000 }]);
    expect([t.requests(), t.waits.size]).toEqual([[], 0]);
    if (decision !== 'denied') expect(await t.ask('a')).toMatchObject({ outcome: 'allowed', how: decision });
    expect(t.sent).toHaveLength(1);
  });

  it('an unlock, also when the agent asked for several things', async () => {
    const t = await setup();
    t.vault.lock();
    await t.askInVain('a');
    const other = t.ask('a', t, { command: 'npm publish --tag next' });
    t.clock.pass(VAULT_ANSWER_WAIT_MS);
    await other;
    await t.unlock();
    expect(t.texts()).toEqual(['a: The Vault is unlocked. Ask again for what you need and carry on.']);
    expect(t.waits.size).toBe(0);
    t.vault.lock();
    await t.unlock();
    expect(t.sent).toHaveLength(1);
  });

  it('a removed entry', async () => {
    const t = await setup();
    await t.askInVain('a');
    t.entries.remove(t.entry);
    expect(t.texts()).toEqual(['a: Nobody can answer this request any more: npm publish token was removed from the Vault. Carry on without it, or say what is blocked.']);
    expect(t.waits.size).toBe(0);
  });

  it('none when the agent is waiting in a new call for the same thing: that one gets it', async () => {
    const t = await setup();
    await t.askInVain('a');
    const again = t.ask('a');
    expect(t.waits.get('a')).not.toHaveProperty('noAnswer');
    await t.answer('a', 'session');
    expect(await again).toMatchObject({ outcome: 'allowed' });
    expect([t.sent, t.waits.size]).toEqual([[], 0]);
  });

  it('also after its CLI dropped the call, but not a call the person stopped', async () => {
    const t = await setup();
    const drops = ['a', 'b'].map((id) => {
      const gone = new AbortController();
      return { id, gone, asked: t.ask(id, t, PUBLISH, gone.signal) };
    });
    t.held.set('b', 'stopped');
    for (const { gone, asked } of drops) {
      gone.abort();
      expect(await asked).toEqual({ outcome: 'dropped' });
    }
    expect(t.waits.get('a')).toMatchObject({ noAnswer: true });
    expect(t.waits.has('b')).toBe(false);
    await t.answer('a', 'once');
    expect(t.texts()).toHaveLength(1);
  });

  it('none to an archived agent, whose requests are closed', async () => {
    const t = await setup();
    await t.askInVain('a');
    t.agents.get('a')!.live = false;
    t.access.agentArchived('a');
    t.asks.agentGone('a');
    expect([t.requests(), t.sent]).toEqual([[], []]);
    const [row] = t.rows();
    expect(row).toMatchObject({ decision: 'no-answer' });
    expect(row).not.toHaveProperty('stillOpen');
    t.vault.lock();
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 0 });
    expect([t.requests(), t.sent]).toEqual([[], []]);
  });
});

describe('when the person removes the Vault', () => {
  const GONE = 'Nobody can answer this any more: the Vault was removed, with everything in it. Carry on without it, or say what is blocked.';

  it('calls that wait end and say so, an agent whose call was over gets one message, and nothing is left for the next Vault', async () => {
    const t = await setup();
    // a: its call is over and its request open. b: its call waits with a request. c: asked while it was locked.
    await t.askInVain('a');
    await t.access.give({ how: 'session', entry: t.entry, agent: 'c' }, desktop);
    const b = expect(t.ask('b')).rejects.toMatchObject({ code: 'none', message: GONE });
    t.vault.lock();
    const c = expect(t.ask('c')).rejects.toMatchObject({ code: 'none', message: GONE });
    await t.vault.remove();
    await Promise.all([b, c]);
    expect(t.texts()).toEqual([`a: ${GONE}`]);
    expect([t.waits.size, t.clock.timers.size, t.access.agentsAsking().size]).toEqual([0, 0, 0]);

    await t.vault.create(PASS);
    expect(t.access.list(desktop).access).toEqual([]);
    t.vault.lock();
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 0 });
    expect(t.sent).toHaveLength(1);
  });

  it('also after a restart, and one that may not be woken hears it later', async () => {
    const t = await setup();
    await t.askInVain('a');
    await t.askInVain('b');
    t.held.set('b', 'stopped');
    const next = t.restart();
    await next.vault.remove();
    expect(t.texts()).toEqual([`a: ${GONE}`]);
    expect(t.waits.get('b')).toMatchObject({ locked: false, notWoken: 'stopped' });
    t.held.clear();
    next.asks.agentChanged('b');
    expect(t.texts()).toEqual([`a: ${GONE}`, `b: ${GONE}`]);
    expect(t.waits.size).toBe(0);
  });
});

describe('an agent that may not be woken', () => {
  it('its answered request says so and why, until it is back at work and is told', async () => {
    const t = await setup();
    await t.askInVain('a');
    t.held.set('a', 'budget');
    const { request } = await t.answer('a', 'session');
    expect(request.untold).toEqual({ decision: 'session', why: 'budget' });
    expect(t.requests()).toEqual([expect.objectContaining({ id: request.id, untold: { decision: 'session', why: 'budget' } })]);
    expect(t.waits.get('a')).toMatchObject({ requestId: request.id, noAnswer: true, notWoken: 'budget' });
    await expect(t.access.answer({ id: request.id, decision: 'denied' }, desktop)).rejects.toMatchObject({ code: 'not_found' });

    t.asks.agentChanged('a');
    expect(t.sent).toEqual([]);
    t.held.delete('a');
    t.asks.agentChanged('a');
    t.asks.agentChanged('a');
    expect(t.texts()).toEqual([expect.stringContaining('You can use npm publish token now, for the rest of this session')]);
    expect([t.requests(), t.waits.size]).toEqual([[], 0]);
    expect(t.told.map((x) => x.why)).toEqual(['budget', undefined]);
  });

  it('is not counted after an unlock', async () => {
    const t = await setup();
    t.vault.lock();
    await t.askInVain('a');
    t.held.set('a', 'limit');
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 0 });
    expect(t.waits.get('a')).toMatchObject({ noAnswer: true, notWoken: 'limit' });
  });

  /** The real `sendVaultNotice`. Max running 0, so a woken agent stays queued. */
  function agentsWith(over: Partial<AgentSummary>) {
    const db = openStore(':memory:');
    cleanups.push(() => db.close());
    const project = { ...db.projects.open('/code/demo', { name: 'demo' }), trusted: true } as Project;
    const settings = defaultSettings();
    settings.agents.maxRunning = 0;
    const svc = new AgentsService({
      ctx: { log: { debug() {}, info() {}, warn() {}, error() {} }, emit: () => true, userDataDir: '/app-data', agentEvents: { push() {} }, roots: { add: () => {}, remove: () => {}, list: () => [] }, getWindow: () => undefined } as never,
      store: db,
      settings: { get: () => settings, onChange: () => () => {}, forProject: async () => settings } as never,
      modelKeys: {} as never,
      worktrees: {} as never,
      mcp: {} as never,
      projects: { get: () => project, require: () => project } as never,
      cli: {} as never,
      platform: { notify: () => {} } as never,
    });
    const spec = AgentSpec.parse({ projectId: project.id, title: 'Publish', goal: 'Publish', mode: 'default', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    const summary = AgentSummary.parse({ id: 'a1', projectId: project.id, title: 'Publish', status: 'turn-ended', mode: 'default', model: 'sonnet', sessionId: 's1', createdAt: 1, updatedAt: 1, ...over });
    svc.supervisor.restore([{ spec, summary, lastSeq: 0 }]);
    return svc;
  }
  it('one whose call waited when oIDE stopped still waits, for an unlock first', () => {
    const svc = agentsWith({ status: 'needs-permission', vaultWait: { since: 5, locked: false, requestId: 'r1' } });
    expect(svc.supervisor.get('a1')).toMatchObject({ status: 'stopped', vaultWait: { since: 5, locked: true, requestId: 'r1', noAnswer: true } });
  });

  const budget = { tokens: 9, workingMs: 1, maxTokens: 5, maxMs: 5, budgets: 1, over: { kind: 'tokens', at: 1 } };
  it.each([
    ['over its budget', { budget }, 'budget'],
    ['stopped', { status: 'stopped' }, 'stopped'],
    ['at its plan limit', { status: 'rate-limited' }, 'limit'],
    ['without its worktree', { resumeBlocked: 'Its worktree is gone.' }, 'blocked'],
    ['that ended its turn', {}, undefined],
  ])('one %s', (_what, over, why) => {
    const svc = agentsWith(over as never);
    const { status } = svc.supervisor.get('a1')!;
    expect(svc.sendVaultNotice('a1', { kind: 'oide-notice', notice: 'vault-unlocked' })).toBe(why);
    expect(svc.supervisor.get('a1')!.status).toBe(why ? status : 'queued');
  });
});

describe('a call that says how the entry must be', () => {
  it('is not told that it can use one that does not fit, asked for while the Vault was locked', async () => {
    const t = await setup();
    await t.access.give({ how: 'session', entry: t.entry, agent: 'a' }, desktop);
    t.vault.lock();
    const checked: string[] = [];
    const check = (id: string) => {
      checked.push(id);
      throw new Error('Only a login');
    };
    const asked = t.asks.ask({ agentId: 'a' }, { entry: NPM, use: PUBLISH, reason: REASON, check });
    t.clock.pass(VAULT_ANSWER_WAIT_MS);
    expect(await asked).toEqual({ outcome: 'no-answer' });
    await t.unlock();
    expect(checked).toEqual([t.entry]);
    expect(t.texts()).toEqual(['a: The Vault is unlocked. Ask again for what you need and carry on.']);
  });
});

describe('an agent at a permission prompt', () => {
  it('hears it once the prompt is answered, so that the prompt stays on screen', () => {
    const held: unknown[] = [];
    const supervisor = {
      get: () => ({ id: 'a1', status: 'needs-permission', pendingPermission: { requestId: 'p1' } }),
      sendOrHold: (_id: string, msg: unknown) => (held.push(msg), 'held'),
      send: () => expect.unreachable('It would hide the prompt'),
    };
    const msg = { kind: 'oide-notice', notice: 'vault-unlocked' } as const;
    expect(AgentsService.prototype.sendVaultNotice.call({ supervisor } as never, 'a1', msg)).toBeUndefined();
    expect(held).toEqual([msg]);
  });
});

describe('after an unlock', () => {
  const always = (t: Awaited<ReturnType<typeof setup>>, project: string) =>
    t.access.give({ how: 'always', entry: t.entry, to: { kind: 'project', id: project, unattended: false }, passphrase: PASS }, desktop);

  it('three agents whose calls are over: one has access and carries on, two need an answer', async () => {
    const t = await setup();
    t.add('has access', 'p2');
    await always(t, 'p2');
    await t.askInVain('a');
    t.vault.lock();
    await t.askInVain('b');
    await t.askInVain('has access');
    expect([...t.waits.values()].map((w) => w.locked)).toEqual([true, true, true]);

    expect(await t.unlock()).toEqual({ carryOn: 1, needAnswer: 2 });
    expect(t.texts()).toEqual([
      'b: The Vault is unlocked. Ask again for what you need and carry on.',
      'has access: You can use npm publish token now, until the user takes it back, for npm publish --access public. Carry on where you stopped.',
    ]);
    expect(t.requests().map((r) => r.agent.id)).toEqual(['a']);
    expect([...t.waits.keys()]).toEqual(['a']);
    // The passphrase given again changes nothing.
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 1 });
    expect(t.sent).toHaveLength(2);
  });

  it('three agents whose calls still wait: the calls go on, with no message', async () => {
    const t = await setup();
    t.add('has access', 'p2');
    await always(t, 'p2');
    t.vault.lock();
    const calls = ['a', 'b', 'has access'].map((id) => t.ask(id));
    expect(await t.unlock()).toEqual({ carryOn: 1, needAnswer: 2 });
    expect(await calls[2]).toMatchObject({ outcome: 'allowed', how: 'always' });
    expect(t.requests().map((r) => r.agent.id)).toEqual(['a', 'b']);
    await t.answer('a', 'denied');
    await t.answer('b', 'once');
    expect((await Promise.all(calls)).map((c) => c.outcome)).toEqual(['denied', 'allowed', 'allowed']);
    expect(t.sent).toEqual([]);
  });

  it('an open request that access now covers is answered by it, and logged', async () => {
    const t = await setup();
    const outside = t.ask('a', t, { command: 'npm deprecate old' });
    t.clock.pass(VAULT_ANSWER_WAIT_MS);
    await outside;
    await always(t, 'p1');
    expect(t.requests()).toHaveLength(1);
    await t.entries.edit({ id: t.entry, commands: ['npm publish', 'npm deprecate'], passphrase: PASS }, desktop);
    t.vault.lock();
    expect(await t.unlock()).toEqual({ carryOn: 1, needAnswer: 0 });
    expect(t.texts()).toEqual([expect.stringMatching(/^a: You can use .* for npm deprecate old\./)]);
    expect(t.rows()[0]).toMatchObject({ agent: { id: 'a' }, decision: 'always', decidedBy: 'grant' });
  });
});

describe('an SSH key, while oIDE reads the host key of the server', () => {
  const HOST = { host: 'git.example.com' };
  const KEY: VaultHostKey = { host: HOST.host, type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:abc', known: false };
  const tick = () => new Promise((r) => setImmediate(r));

  async function ssh() {
    const lookups: Array<(keys: VaultHostKey[]) => void> = [];
    const t = await setup({ prepareSsh: () => new Promise((resolve) => void lookups.push(resolve)) });
    t.entries.makeSshKey({ name: 'Deploy', note: '', hosts: [HOST.host] });
    const ask = (signal?: AbortSignal) => t.asks.ask({ agentId: 'a' }, { entry: 'deploy', use: HOST, reason: REASON }, signal);
    /** The server answers the oldest lookup. */
    const found = async () => (lookups.shift()!([KEY]), tick());
    return { ...t, ask, found, lookups };
  }

  it('there is nothing to answer yet; then the request shows it, also after a restart, and a yes is for that key', async () => {
    const t = await ssh();
    const asked = t.ask();
    await tick();
    expect([t.requests(), t.waits.size]).toEqual([[], 0]);
    await t.found();
    const [request] = t.requests();
    expect(request).toMatchObject({ use: HOST, outside: false, hostKeys: [KEY] });
    expect(t.waits.get('a')).toMatchObject({ requestId: request!.id });
    t.clock.pass(VAULT_ANSWER_WAIT_MS);
    expect(await asked).toEqual({ outcome: 'no-answer', name: 'Deploy' });

    const next = t.restart();
    await next.unlock();
    expect(next.requests()).toEqual([request]);
    await next.answer('a', 'session');
    expect(next.store.listEntries().entries.find((e) => e.name === 'Deploy')!.hostKeys).toEqual([KEY]);
  });

  it('the answer tells the agent about a host that ssh may not know', async () => {
    const t = await ssh();
    const asked = t.ask();
    await t.found();
    await t.answer('a', 'session');
    expect(await asked).toMatchObject({ outcome: 'allowed', how: 'session', newHost: { fingerprints: ['SHA256:abc'] } });
  });

  it('locked meanwhile: the unlock looks again, counts the agent, and opens one request', async () => {
    const t = await ssh();
    void t.ask();
    t.vault.lock();
    await t.found();
    expect(t.waits.get('a')).toEqual({ since: START, locked: true });
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 1 });
    expect(t.lookups).toHaveLength(1);
    await t.found();
    expect(t.requests()).toHaveLength(1);
  });

  it('locked and unlocked meanwhile: still one lookup and one request', async () => {
    const t = await ssh();
    void t.ask();
    t.vault.lock();
    expect(await t.unlock()).toEqual({ carryOn: 0, needAnswer: 1 });
    expect(t.lookups).toHaveLength(1);
    await t.found();
    expect(t.requests()).toHaveLength(1);
  });

  it('its time is up meanwhile: the request opens and stays, and the call returns', async () => {
    const t = await ssh();
    const asked = t.ask();
    t.clock.pass(VAULT_ANSWER_WAIT_MS);
    await t.found();
    expect(await asked).toEqual({ outcome: 'no-answer', name: 'Deploy' });
    expect(t.waits.get('a')).toMatchObject({ requestId: t.requests()[0]!.id, noAnswer: true });
  });

  it('dropped meanwhile: no request, and nothing to wait for', async () => {
    const t = await ssh();
    const cli = new AbortController();
    const asked = t.ask(cli.signal);
    cli.abort();
    await t.found();
    expect(await asked).toEqual({ outcome: 'dropped' });
    expect([t.requests(), t.waits.size, t.sent]).toEqual([[], 0, []]);
  });
});

describe('after a restart', () => {
  it('no request made while the Vault was unlocked is lost, and its answer still reaches the agent', async () => {
    const t = await setup();
    await t.askInVain('a');
    const waiting = t.ask('b');
    const before = t.requests();
    expect(before.map((r) => r.agent.id)).toEqual(['a', 'b']);
    // Nothing readable of them is on the disk.
    const stored = t.d.db.prepare('SELECT id, data FROM vault_requests').all() as Array<{ id: string; data: Uint8Array }>;
    expect(stored.map((r) => r.id).sort()).toEqual(before.map((r) => r.id).sort());
    for (const { data } of stored) for (const text of [NPM, 'npm publish', REASON, 'p1']) expect(Buffer.from(data).includes(text)).toBe(false);

    const next = t.restart();
    expect([...t.waits.values()]).toEqual(before.map((r) => ({ since: r.at, locked: true, requestId: r.id, noAnswer: true })));
    expect(await next.unlock()).toEqual({ carryOn: 0, needAnswer: 2 });
    expect(next.requests()).toEqual(before);
    expect(t.sent).toEqual([]);
    await next.answer('a', 'once');
    await next.answer('b', 'denied');
    expect(t.texts()).toEqual([expect.stringContaining('a: You can use npm publish token now, once'), expect.stringContaining('b: npm publish token was denied')]);
    expect(await t.ask('a', next)).toMatchObject({ outcome: 'allowed', how: 'once' });
    expect(t.d.db.prepare('SELECT count(*) AS n FROM vault_requests').get()).toEqual({ n: 0 });
    void waiting;
  });

  it('an agent that asked while it was locked is told to ask again, once', async () => {
    const t = await setup();
    t.vault.lock();
    await t.askInVain('a');
    const next = t.restart();
    expect(t.waits.get('a')).toMatchObject({ locked: true, noAnswer: true });
    expect(await next.unlock()).toEqual({ carryOn: 1, needAnswer: 0 });
    expect(t.texts()).toEqual(['a: The Vault is unlocked. Ask again for what you need and carry on.']);
    expect(t.waits.size).toBe(0);
  });

  it('a request of an agent archived meanwhile is closed, and one that cannot be read leads to asking again', async () => {
    const t = await setup();
    await t.askInVain('a');
    await t.askInVain('b');
    t.d.db.prepare("UPDATE vault_requests SET data = x'01' WHERE id = ?").run(t.requests().find((r) => r.agent.id === 'b')!.id);
    t.agents.get('a')!.live = false;
    t.waits.delete('a');
    const next = t.restart();
    expect(await next.unlock()).toEqual({ carryOn: 1, needAnswer: 0 });
    expect(t.sent.map((s) => [s.agent, s.msg.notice])).toEqual([['b', 'vault-unlocked']]);
    expect(t.d.db.prepare('SELECT count(*) AS n FROM vault_requests').get()).toEqual({ n: 0 });
  });
});

describe('what the person is told of requests', () => {
  const TAG = { command: 'npm publish --tag next' };
  /** The notices as `AgentsService` asks for them: at each new summary of an agent, and before it at each change of the lock. */
  async function told() {
    const news: string[] = [];
    let locks = 0;
    const seen = () => {
      const { locked, requests } = notices.news([...t.waits].map(([id, vaultWait]) => AgentSummary.parse({ id, projectId: 'p1', title: id, status: 'needs-permission', mode: 'default', model: 'opus', createdAt: 1, updatedAt: 1, vaultWait })));
      if (locked) locks++;
      news.push(...requests.map((a) => a.vaultWait!.requestId!));
    };
    const t = await setup({}, seen);
    const notices: VaultWaitNotices = new VaultWaitNotices((id) => t.access.isOpen(id));
    notices.changed(false);
    /** Asks, and its call ends without an answer. The id of its request. */
    const left = async (agent: string, use = PUBLISH) => {
      const asked = t.ask(agent, t, use);
      const id = t.waits.get(agent)!.requestId!;
      t.clock.pass(VAULT_ANSWER_WAIT_MS);
      await asked;
      return id;
    };
    const lock = () => (notices.changed(true), t.vault.lock());
    const unlock = () => (notices.changed(false), t.unlock());
    const answer = (id: string) => t.access.answer({ id, decision: 'denied' }, desktop);
    const kept = () => [...(notices as unknown as { told: Set<string> }).told];
    return { ...t, news, locks: () => locks, left, lock, unlock, answer, kept };
  }

  it('two of one agent are each told once, also when the second is answered first; a new one is told', async () => {
    const t = await told();
    const r1 = await t.left('a');
    const asked = t.ask('a', t, TAG);
    const r2 = t.waits.get('a')!.requestId!;
    expect([r2 === r1, t.news]).toEqual([false, [r1, r2]]);
    await t.answer(r2);
    await asked;
    // It names the first again.
    expect(t.waits.get('a')).toMatchObject({ requestId: r1, noAnswer: true });
    expect(t.news).toEqual([r1, r2]);

    void t.ask('a', t, { command: 'npm publish --tag beta' });
    const r3 = t.waits.get('a')!.requestId!;
    expect(t.news).toEqual([r1, r2, r3]);
  });

  it('those of two agents are each told', async () => {
    const t = await told();
    const ids = [await t.left('a'), await t.left('b')];
    expect(new Set(ids).size).toBe(2);
    expect(t.news).toEqual(ids);
  });

  it('none is told again after the Vault was locked and unlocked, also one that no summary named meanwhile', async () => {
    const t = await told();
    const r1 = await t.left('a');
    void t.ask('a', t, TAG);
    const r2 = t.waits.get('a')!.requestId!;
    t.lock();
    expect(t.waits.get('a')).toMatchObject({ requestId: r2, locked: true });
    await t.unlock();
    await t.answer(r2);
    expect(t.waits.get('a')).toMatchObject({ requestId: r1, locked: false });
    expect([t.news, t.locks()]).toEqual([[r1, r2], 1]);
  });

  it('one that is over is forgotten: answered, or its agent or entry is gone', async () => {
    const t = await told();
    const r1 = await t.left('a');
    const r2 = await t.left('a', TAG);
    const r3 = await t.left('b');
    expect(t.kept()).toEqual([r1, r2, r3]);
    await t.answer(r2);
    const r4 = await t.left('c');
    expect(t.kept()).toEqual([r1, r3, r4]);
    t.agents.delete('b');
    t.access.agentRemoved('b');
    t.asks.agentGone('b');
    t.waits.delete('b');
    await t.answer(r4);
    expect(t.kept()).toEqual([r1]);
    t.entries.remove(t.entry);
    expect([t.kept(), t.waits.size]).toEqual([[], 0]);
    expect(t.news).toEqual([r1, r2, r3, r4]);
  });
});

async function until<T>(fn: () => T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 10))) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

/** One run of oIDE: the Vault, the MCP server and the real supervisor, as core.ts puts them together. `saved` outlives it, as `d` does. */
async function runOn(d: Database, clock: ReturnType<typeof fakeClock>, { maxRunning, saved = new Map() }: { maxRunning: number; saved?: Map<string, RestoreEntry> }) {
  const settings = Settings.parse({ claude: {}, models: {}, agents: { maxRunning, notifications: {} }, permissions: {}, ui: {} });
  const cli = CliInfo.parse({ found: true, path: FAKE_CLAUDE, version: '2.1.325', inTestedRange: true, features: {} });
  const late: { sup?: Supervisor } = {};
  const t = vaultOn(d, clock, {
    agent: (id) => {
      const [s, spec] = [late.sup?.get(id), late.sup?.spec(id)];
      return s && spec && { title: s.title, spec, live: true };
    },
    setWait: (id, w) => late.sup?.setVaultWait(id, w),
    wake: (id, msg) => void late.sup!.send(id, msg),
    stopped: (id) => late.sup?.get(id)?.status === 'stopped',
  });
  const mcp = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-vault-')), vault: Object.assign(t.asks, { fetch: () => Promise.reject(new Error('fetch.test.ts is for this')) }) });
  await mcp.start();
  const provider: SettingsProvider = { get: () => settings, cli: () => cli, project: () => ({ path: '/repo', name: 'repo', trusted: true, rules: { allow: [], deny: [] } }) };
  const events: AgentEvent[] = [];
  const sup = new Supervisor({
    worktrees: { create: async () => ({ path: mkdtempSync(join(tmpdir(), 'oide-vault-wt-')), branch: 'oide/x', baseRef: 'main' }) },
    sink: {
      append: (e) => void events.push(e),
      saveSummary: (summary, spec) => void saved.set(summary.id, structuredClone({ summary, spec, lastSeq: events.findLast((e) => e.agentId === summary.id)?.seq ?? 0 })),
    },
    settings: provider,
    broker: mcp,
  });
  late.sup = sup;
  /** In the order of `dispose` in core.ts. */
  const quit = async () => {
    t.vault.dispose();
    t.asks.dispose();
    await mcp.close();
    await sup.shutdown();
  };
  cleanups.push(quit);
  return { ...t, sup, events, saved, quit };
}

const spec = (title: string, call: { command: string }): AgentSpecInput => ({
  projectId: 'p1',
  title,
  goal: `[fake-scenario:mcp-tool] [fake-tool:mcp__oide__vault_ask] [fake-args:${JSON.stringify({ entry: NPM, ...call, reason: REASON })}]`,
  mode: 'auto',
  strategy: { kind: 'single', lead: { model: 'sonnet' } },
});

async function firstRun(maxRunning: number) {
  const clock = fakeClock();
  const d = openDatabase(':memory:');
  cleanups.push(() => d.close());
  const t = await runOn(d, clock, { maxRunning });
  await t.vault.create(PASS);
  t.entries.add({ name: NPM, note: '', hosts: [], commands: ['npm publish'], value: { kind: 'token', token: 'the-value' } });
  return { ...t, clock };
}

describe('oIDE quits while calls wait, on the real supervisor and the fake CLI', () => {
  it('the agents wait on in the next run, but not one the person stopped', { timeout: 60_000 }, async () => {
    const t = await firstRun(3);
    const start = async (title: string, command: string) => (await t.sup.spawn(spec(title, { command })))[0]!.id;
    const open = await start('Open', 'npm publish');
    const stopped = await start('Stopped', 'npm publish --tag next');
    const requestId = await until(() => t.sup.get(open)!.vaultWait?.requestId, 'the request');
    await until(() => t.sup.get(stopped)!.vaultWait?.requestId, 'the request of the one that is stopped');
    t.vault.lock();
    const locked = await start('Locked', 'npm publish --tag beta');
    await until(() => t.sup.get(locked)!.vaultWait, 'the call that waits for the unlock');
    // The person's stop and the quit come together: its call has not heard of either.
    const stop = t.sup.stop(stopped);
    await Promise.all([stop, t.quit()]);

    const next = await runOn(t.d, t.clock, { maxRunning: 3, saved: t.saved });
    next.sup.restore([...t.saved.values()]);
    // As `AgentsService.restore`: those that were working when it quit.
    for (const id of [open, locked]) await next.sup.resume(id);
    next.asks.restore(next.sup.list());
    await until(() => [open, locked].every((id) => next.sup.get(id)!.status === 'turn-ended'), 'their sessions');
    const wait = (id: string) => AgentSummary.parse(next.sup.get(id)).vaultWait;
    expect(wait(open)).toEqual({ since: START, locked: true, requestId, noAnswer: true });
    expect(wait(locked)).toEqual({ since: START, locked: true, noAnswer: true });
    expect(wait(stopped)).toBeUndefined();
    // Whom the unlock dialog counts.
    expect(next.sup.list().filter(waitsOnVault).map((a) => a.id).sort()).toEqual([open, locked].sort());

    const told = (id: string) => next.events.flatMap((e) => (e.agentId === id && e.type === 'user-text' && e.origin === 'oide' ? [e.text] : []));
    await next.unlock();
    await until(() => told(locked).length, 'the message to ask again');
    expect(told(locked)).toEqual([expect.stringContaining('The Vault is unlocked. Ask again for what you need and carry on.')]);
    expect(wait(open)).toEqual({ since: START, locked: false, requestId, noAnswer: true });
    expect(told(open)).toEqual([]);

    await next.answer(open, 'once');
    expect(wait(open)).toBeUndefined();
    await until(() => told(open).length, 'the answer');
    expect(told(open)).toEqual([expect.stringContaining('You can use npm publish token now, once, for npm publish.')]);
    expect(told(stopped)).toEqual([]);
  });
});

describe('with Max running 1, on the real supervisor and the fake CLI', () => {
  it('the waiting agent frees its slot, a queued one starts, and the late answer queues the first until the slot is free', { timeout: 60_000 }, async () => {
    const t = await firstRun(1);
    const { sup, events, clock } = t;
    let most = 0;
    sup.on('summary', () => (most = Math.max(most, sup.runningCount())));

    const [first] = await sup.spawn(spec('First', PUBLISH));
    await until(() => sup.get(first!.id)!.vaultWait?.requestId, 'the first request');
    // The second waits in a call too, so it holds the slot for as long as this test needs.
    const [second] = await sup.spawn(spec('Second', { command: 'npm publish --tag next' }));
    const status = (a: typeof first) => sup.get(a!.id)!.status;
    expect([status(first), status(second)]).toEqual(['needs-permission', 'queued']);

    clock.pass(VAULT_ANSWER_WAIT_MS);
    await until(() => sup.get(second!.id)!.vaultWait?.requestId, 'the second agent to start and ask');
    expect(status(first)).toBe('turn-ended');
    expect(AgentSummary.parse(sup.get(first!.id)).vaultWait).toMatchObject({ noAnswer: true, requestId: expect.any(String) });
    expect(events.some((e) => e.agentId === first!.id && e.type === 'tool-result' && JSON.stringify(e).includes('There is no answer yet for npm publish token.'))).toBe(true);

    await t.answer(first!.id, 'once');
    await until(() => status(first) === 'queued', 'the first agent to queue');
    expect(sup.get(first!.id)!.vaultWait).toBeUndefined();
    expect(status(second)).toBe('needs-permission');
    const messages = () => events.filter((e) => e.agentId === first!.id && e.type === 'user-text' && e.origin === 'oide');
    expect(messages()).toEqual([]);

    await t.answer(second!.id, 'denied');
    await until(() => messages().length && status(first) === 'turn-ended', 'the first agent to go on and finish');
    expect(messages()).toEqual([expect.objectContaining({ notice: 'oIDE told the agent that it can use npm publish token now', text: expect.stringContaining('You can use npm publish token now, once, for npm publish --access public. Carry on where you stopped.') })]);
    expect(most).toBe(1);
  });
});
