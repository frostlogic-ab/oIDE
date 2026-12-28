import { describe, expect, it } from 'vitest';
import { Commands, type OrchestratorStatus, type OrchestratorThreadPage } from '@oide/protocol';
import { MemorySecretStore, openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { ORCHESTRATOR_COMMANDS, registerOrchestratorHandlers } from './orchestrator.js';

const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };

const status: OrchestratorStatus = { state: 'idle', agentId: 'agt-1', voiceMode: 'local', presentation: 'drive', realtimeKeys: { 'openai-realtime': false, 'gemini-live': false } };

function setup(web = false, secrets = new MemorySecretStore()) {
  const sent: Array<[string, string]> = [];
  const started: unknown[] = [];
  const interrupted: string[] = [];
  const returnedTo: string[] = [];
  const orchestrator = {
    start: async (opts: { byPerson?: boolean }) => (started.push(opts), status),
    stop: async () => ({ ...status, state: 'off' as const }),
    returnWords: () => void returnedTo.push('asked'),
    status: () => ({ ...status, realtimeKeys: { 'openai-realtime': secrets.has('voice:openai-realtime'), 'gemini-live': secrets.has('voice:gemini-live') } }),
    send: async (text: string, source: string) => void sent.push([text, source]),
    interruptTurn: async (by: string) => void interrupted.push(by),
  };
  const plans = { activeId: null, plans: [] };
  const orchestratorPlans = { list: () => plans, switchPlan: () => plans, endPlan: () => plans };
  const drove: string[] = [];
  const drive = { pause: () => drove.push('pause'), resume: () => drove.push('resume'), stop: async () => void drove.push('stop') };
  const answered: Array<[string, string]> = [];
  const confirmations = { answer: (id: string, action: string) => id === 'confirm-1' && answered.push([id, action]) > 0 };
  const closed: string[] = [];
  const voice = { realtime: { closeAll: () => closed.push('closeAll'), keyChanged: (p: string) => closed.push(`keyChanged:${p}`) } };
  const router = new IpcRouter();
  registerOrchestratorHandlers(router, { platform: { web }, orchestrator, orchestratorPlans, drive, confirmations, secrets, voice } as unknown as Services, {} as MainContext);
  return { sent, returnedTo, started, interrupted, drove, answered, secrets, closed, call: (command: string, input: unknown) => router.dispatch({ command, input }, meta) };
}

/** The orchestrator's commands (ADR 0059) on main's orchestrator service, the same on the desktop and in web mode (ADR 0025). */
describe.each([
  ['on the desktop', false],
  ['in web mode', true],
])('orchestrator handlers %s', (_where, web) => {
  it('cover every orchestrator.* command in the contract', () => {
    expect([...ORCHESTRATOR_COMMANDS].sort()).toEqual(Object.keys(Commands).filter((c) => c.startsWith('orchestrator.')).sort());
  });

  it('start, stop, status and send go to the service, after validating the input', async () => {
    const { call, sent, started, returnedTo } = setup(web);
    expect(await call('orchestrator.start', undefined)).toMatchObject({ ok: true, value: { state: 'idle', agentId: 'agt-1' } });
    // The person asked: one its plan limit stopped goes on too.
    expect(started).toEqual([{ byPerson: true }]);
    expect(await call('orchestrator.status', undefined)).toMatchObject({ ok: true, value: { state: 'idle' } });
    // Words a stop gave back while no window was open go to the one that asks.
    expect(returnedTo).toEqual(['asked']);
    expect(await call('orchestrator.stop', undefined)).toMatchObject({ ok: true, value: { state: 'off' } });
    expect(await call('orchestrator.send', { text: ' Create a design for this brief ', source: 'voice' })).toMatchObject({ ok: true });
    expect(sent).toEqual([['Create a design for this brief', 'voice']]);
    expect(await call('orchestrator.send', { text: 'hi', source: 'agent' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('"stop" (Esc twice, the Stop button) also closes the cloud realtime voice; other requests do not', async () => {
    const { call, closed, sent } = setup(web);
    await call('orchestrator.send', { text: 'Open the board', source: 'text' });
    expect(closed).toEqual([]);
    await call('orchestrator.send', { text: 'stop', source: 'text' });
    expect(closed).toEqual(['closeAll']);
    expect(sent.at(-1)).toEqual(['stop', 'text']);
  });

  it("setRealtimeKey stores the person's own key in the secrets store and Remove deletes it; the key never comes back", async () => {
    const { call, secrets } = setup(web);
    const saved = await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: ' sk-test-12345678 ' });
    expect(saved).toMatchObject({ ok: true, value: { realtimeKeys: { 'openai-realtime': true, 'gemini-live': false } } });
    expect(JSON.stringify(saved)).not.toContain('sk-test');
    expect(secrets.get('voice:openai-realtime')).toBe('sk-test-12345678');
    expect(await call('orchestrator.setRealtimeKey', { provider: 'openai-realtime', key: null })).toMatchObject({ ok: true, value: { realtimeKeys: { 'openai-realtime': false } } });
    expect(secrets.has('voice:openai-realtime')).toBe(false);
    expect(await call('orchestrator.setRealtimeKey', { provider: 'gemini-live', key: 'short' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('orchestrator.setRealtimeKey', { provider: 'local', key: 'sk-test-12345678' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('setRealtimeKey answers unavailable when secure storage is off, and saves nothing', async () => {
    const secrets = new MemorySecretStore();
    secrets.set = () => {
      throw new Error('Secure storage is not available on this system; the secret was not saved.');
    };
    const { call } = setup(web, secrets);
    expect(await call('orchestrator.setRealtimeKey', { provider: 'gemini-live', key: 'AIza-test-12345678' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(secrets.has('voice:gemini-live')).toBe(false);
  });

  it("confirmAnswer passes the pill's Cancel or Now on for the exact running countdown only", async () => {
    const { call, answered } = setup(web);
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'now' })).toMatchObject({ ok: true });
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-2', action: 'cancel' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call('orchestrator.confirmAnswer', { id: 'confirm-1', action: 'allow' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(answered).toEqual([['confirm-1', 'now']]);
  });

  describe('orchestrator.thread', () => {
    /** Two orchestrator agents (the first archived) and an ordinary one between them. */
    function threads() {
      const store = openStore(':memory:');
      const projectId = store.projects.open('/code/oide').id;
      const add = (id: string, kind?: 'orchestrator') =>
        store.agents.insert({ id, projectId, spec: { projectId, title: id, goal: 'x', strategy: { kind: 'single', lead: { model: 'opus' } }, ...(kind ? { kind } : {}) }, status: 'done' });
      add('o1', 'orchestrator');
      add('o2', 'orchestrator');
      add('other');
      const say = (agentId: string, ts: number) => store.events.appendDraft(agentId, { type: 'assistant-text', text: `${agentId}@${ts}` }, undefined, ts);
      // o1's last events come after o2's first ones, two at the same time; its clock went back once (its seq order stays).
      for (const ts of [10, 20, 30, 28, 40, 60]) say('o1', ts);
      for (const ts of [50, 60, 70, 80]) say('o2', ts);
      for (const ts of [15, 55, 90]) say('other', ts);
      store.database.db.prepare('UPDATE agents SET archived_at = 65 WHERE id = ?').run('o1');
      const router = new IpcRouter();
      registerOrchestratorHandlers(router, { platform: { web }, orchestrator: {}, store } as unknown as Services, {} as MainContext);
      const page = async (limit: number, before?: string): Promise<OrchestratorThreadPage> => {
        const r = await router.dispatch({ command: 'orchestrator.thread', input: { limit, ...(before === undefined ? {} : { before }) } }, meta);
        if (!r.ok) throw new Error(r.error.code);
        return r.value as OrchestratorThreadPage;
      };
      return { store, say, page };
    }
    const texts = (p: OrchestratorThreadPage) => p.events.map((e) => (e.type === 'assistant-text' ? e.text : e.type));
    const NEWEST_FIRST = ['o2@80', 'o2@70', 'o2@60', 'o1@60', 'o2@50', 'o1@40', 'o1@28', 'o1@30', 'o1@20', 'o1@10'];

    it.each([1, 2, 3, 4, 7, 10, 100])('pages of %i run across both agents in time order, none missing or repeated', async (limit) => {
      const { page } = threads();
      const seen: string[] = [];
      let before: string | undefined;
      let pages = 0;
      do {
        const p = await page(limit, before);
        expect(p.events.length).toBeLessThanOrEqual(limit);
        seen.push(...texts(p));
        before = p.next;
        pages++;
      } while (before !== undefined);
      expect(seen).toEqual(NEWEST_FIRST);
      expect(pages).toBe(Math.ceil(NEWEST_FIRST.length / limit));
    });

    it('events that arrive between two pages do not move the older page', async () => {
      const { page, say } = threads();
      const first = await page(2);
      say('o2', 100);
      say('o1', 101);
      expect(texts(await page(100, first.next))).toEqual(NEWEST_FIRST.slice(2));
    });

    it('still pages back to the first message once the start-up retention has run', async () => {
      const { store, page } = threads();
      // Every event is from 1970: far older than 30 days.
      store.events.appendDraft('o2', { type: 'stderr', text: 'warning' }, undefined, 85);
      store.events.compactOlderThan(30);
      expect(store.events.list('other')).toEqual([]);
      const seen: string[] = [];
      let before: string | undefined;
      do {
        const p = await page(3, before);
        seen.push(...texts(p));
        before = p.next;
      } while (before !== undefined);
      expect(seen).toEqual(NEWEST_FIRST);
    });

    it('reads orchestrator agents only, whatever the cursor names, and refuses one that is not a cursor', async () => {
      const { page } = threads();
      const forged = Buffer.from(JSON.stringify([['other', 99]])).toString('base64url');
      expect(await page(100, forged)).toEqual({ events: [] });
      await expect(page(100, 'nonsense')).rejects.toThrow('invalid_input');
    });
  });

  it('Stop, the drive controls and the plans reach their services', async () => {
    const { call, closed, interrupted, drove } = setup(web);
    expect(await call('orchestrator.interrupt', { by: 'esc' })).toMatchObject({ ok: true });
    expect(interrupted).toEqual(['esc']);
    expect(closed).toEqual(['closeAll']);
    for (const action of ['pause', 'resume', 'stop']) expect(await call('orchestrator.drive', { action }), action).toMatchObject({ ok: true });
    expect(drove).toEqual(['pause', 'resume', 'stop']);
    expect(await call('orchestrator.listPlans', undefined)).toMatchObject({ ok: true, value: { plans: [] } });
    for (const name of ['orchestrator.switchPlan', 'orchestrator.endPlan']) expect(await call(name, { id: 'plan-12345678' }), name).toMatchObject({ ok: true, value: { plans: [] } });
  });
});
