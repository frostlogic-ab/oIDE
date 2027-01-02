import { afterEach, describe, expect, it } from 'vitest';
import { ORCHESTRATOR_HELLO, ORCHESTRATOR_QUIET_REPLY, ORCHESTRATOR_RESTART_NOTE, orchestratorChangesBlock, THREAD_LIMITS, THREAD_RECORD_NOTE, type AgentEventDraft, type AgentSpecInput, type TopicPart } from '@oide/protocol';
import { openStore, type Store } from '@oide/store';
import { OrchestratorThreadService, type OrchestratorThreadDeps } from './orchestrator-thread.js';

/** Looking up the thread, on a real store: an archived orchestrator agent (`old`) and the live one (`now`). */

const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

const HOUR = 3_600_000;
const T0 = new Date('2026-12-14T09:00:00').getTime();
const T1 = new Date('2026-12-21T09:00:00').getTime();
const CTX = { agentId: 'now', projectId: 'p1' };

function setup(deps: Partial<OrchestratorThreadDeps> = {}) {
  const store = openStore(':memory:');
  stores.push(store);
  const project = store.projects.open('/shop', { name: 'shop' });
  const agent = (id: string, kind: 'orchestrator' | undefined, createdAt: number, archivedAt?: number) =>
    store.agents.insert({
      id,
      projectId: project.id,
      status: 'stopped',
      createdAt,
      ...(archivedAt ? { archivedAt } : {}),
      spec: { ...(kind ? { kind } : {}), projectId: project.id, title: id, goal: 'x', strategy: { kind: 'single', lead: { model: 'sonnet' } } } as AgentSpecInput,
    });
  agent('old', 'orchestrator', T0, T0 + 24 * HOUR);
  agent('builder', undefined, T0 + HOUR);
  agent('now', 'orchestrator', T1);
  let clock = 0;
  const add = (agentId: string, draft: AgentEventDraft, ts?: number) => store.events.appendDraft(agentId, draft, undefined, ts ?? (agentId === 'now' ? T1 : T0) + ++clock);
  const person = (agentId: string, text: string, ts?: number) => add(agentId, { type: 'user-text', text }, ts);
  const reply = (agentId: string, text: string, ts?: number) => add(agentId, { type: 'assistant-text', text }, ts);
  const call = (agentId: string, toolUseId: string, name: string, input: unknown, result: unknown) => {
    const used = add(agentId, { type: 'tool-use', toolUseId, name, input });
    add(agentId, { type: 'tool-result', toolUseId, isError: false, content: JSON.stringify(result) });
    return used;
  };
  const tracked: unknown[] = [];
  const reads: Array<{ agentId: string; limit: number }> = [];
  const svc = new OrchestratorThreadService({
    isOrchestrator: (id) => id === 'now',
    agents: () => store.agents.idsOfKind('orchestrator'),
    events: (id, opts) => {
      reads.push({ agentId: id, limit: opts.limit });
      return store.events.list(id, opts);
    },
    turnFromPerson: () => false,
    track: (p) => void tracked.push(p),
    ...deps,
  });
  const texts = async (words: string, more: object = {}) => (await svc.search(CTX, { words, ...more })).lines.map((l) => l.text);
  return { store, svc, add, person, reply, call, tracked, reads, texts };
}

describe('thread_search', () => {
  it("with a topic finds only that topic's lines, over its parts and pages, newest first", async () => {
    let parts: Record<string, TopicPart[]> = {};
    const t = setup({ topicParts: (id) => parts[id], pageSize: 3 });
    t.person('old', 'page before any topic');
    const a = t.person('old', 'checkout page 1').seq;
    for (let i = 2; i < 8; i++) t.reply('old', `checkout page ${i}`);
    const aEnd = t.reply('old', 'checkout page 8').seq;
    const b = t.person('old', 'landing page').seq;
    t.reply('old', 'landing page done');
    t.person('now', 'another landing page');
    const back = t.person('now', 'back to the checkout page').seq;
    parts = { t1: [{ agentId: 'old', from: a, to: aEnd }, { agentId: 'now', from: back }], t2: [{ agentId: 'old', from: b, to: b }] };
    expect(await t.texts('page', { topic: 't1', last: 20 })).toEqual(['back to the checkout page', ...Array.from({ length: 8 }, (_, i) => `checkout page ${8 - i}`)]);
    expect(await t.texts('page', { topic: 't2' })).toEqual(['landing page']);
    expect(await t.texts('landing', { topic: 't1' })).toEqual([]);
    // Everything in the topic was read: not "stopped early", though older lines are left.
    expect((await t.svc.search(CTX, { words: 'landing', topic: 't1' })).stoppedEarly).toBeUndefined();
    // Dates still count within it.
    expect(await t.texts('page', { topic: 't1', from: '2026-12-21' })).toEqual(['back to the checkout page']);
    expect(await t.texts('page', { topic: 't1', to: '2026-12-15', last: 1 })).toEqual(['checkout page 8']);
    await expect(t.svc.search(CTX, { words: 'page', topic: 't9' })).rejects.toThrow(/No topic t9/);
  });

  it("finds a person's line from an earlier, archived orchestrator agent, with its time and a ref", async () => {
    const t = setup();
    const said = t.person('old', 'Let us use one page for the Checkout, no steps');
    t.reply('old', 'Good. I will tell the design agent.');
    t.person('builder', 'checkout page of a builder');
    t.person('now', 'Open the Wall');
    const out = await t.svc.search(CTX, { words: 'PAGE checkout' });
    expect(out.note).toBe(THREAD_RECORD_NOTE);
    expect(out.lines).toEqual([{ ref: `old:${said.seq}`, at: expect.stringMatching(/^2026-12-14T09:00:00\.\d{3}[+-]\d{2}:\d{2}$/), who: 'person', text: 'Let us use one page for the Checkout, no steps' }]);
    expect(new Date(out.lines[0]!.at).getTime()).toBe(said.ts);
    expect(out.stoppedEarly).toBeUndefined();
    expect(t.tracked).toEqual([{ tool: 'search', lines: '1', stopped_early: false }]);
  });

  it("never finds notices, quiet replies, oIDE's own lines, thinking, tool results, subagents or its own look-ups", async () => {
    const t = setup();
    t.person('old', ORCHESTRATOR_HELLO);
    t.add('old', { type: 'user-text', text: 'zebra finished', notice: 'zebra finished' });
    t.add('old', { type: 'user-text', text: 'zebra merge conflicts', origin: 'oide' });
    t.person('old', `${ORCHESTRATOR_RESTART_NOTE}\n\n${orchestratorChangesBlock('Autopilot is on for zebra')}\n\nOpen the board`);
    t.reply('old', ORCHESTRATOR_QUIET_REPLY);
    t.add('old', { type: 'thinking', text: 'zebra thoughts' });
    t.add('old', { type: 'assistant-text', text: 'zebra lookup', parentToolUseId: 'sub' });
    t.call('old', 'r', 'mcp__oide__board_read', { id: 'b1' }, { board: { id: 'b1', title: 'zebra board' } });
    t.call('old', 's', 'mcp__oide__thread_search', { words: 'zebra' }, { lines: [{ text: 'zebra' }] });
    t.call('old', 'x', 'mcp__oide__thread_read', { ref: 'old:1' }, { lines: [{ text: 'zebra' }] });
    t.call('old', 'b', 'Bash', { command: 'echo zebra' }, 'zebra');
    expect(await t.texts('zebra')).toEqual([]);
    for (const words of ['NOTHING_TO_SAY', 'oIDE just started you', 'CLI exited', 'Autopilot']) expect(await t.texts(words), words).toEqual([]);
    expect(await t.texts('open board')).toEqual(['Open the board']);
  });

  it('finds an action as the short line the panel shows, also when its names and outcome are on other pages', async () => {
    for (const pageSize of [500, 2]) {
      const t = setup({ pageSize });
      t.call('old', 'r', 'mcp__oide__board_read', { id: 'b1' }, { cards: [{ id: 'c_1', title: 'Fix header' }] });
      const used = t.add('old', { type: 'tool-use', toolUseId: 'm', name: 'mcp__oide__board_update', input: { id: 'b1', ops: [{ op: 'move_card', cardId: 'c_1', column: 'Approved' }] } });
      t.add('old', { type: 'tool-result', toolUseId: 'm', isError: false, content: '{"ok":true}' });
      t.reply('old', 'Done.');
      const { lines } = await t.svc.search(CTX, { words: 'fix header' });
      expect(lines, String(pageSize)).toMatchObject([{ ref: `old:${used.seq}`, who: 'action', text: 'Moved Fix header to Approved' }]);
    }
  });

  it('answers the newest lines first: 8 by default, as many as asked, across agents and pages', async () => {
    const t = setup({ pageSize: 3 });
    for (let i = 0; i < 12; i++) t.person('old', `plan ${i}`);
    for (let i = 12; i < 15; i++) t.person('now', `plan ${i}`);
    expect(await t.texts('plan')).toEqual([14, 13, 12, 11, 10, 9, 8, 7].map((i) => `plan ${i}`));
    expect(await t.texts('plan', { last: 2 })).toEqual(['plan 14', 'plan 13']);
    expect(await t.texts('plan', { last: 20 })).toHaveLength(15);
  });

  it('cuts a line to 300 characters around the match', async () => {
    const t = setup();
    t.person('old', `${'a '.repeat(2000)}the checkout page ${'b '.repeat(2000)}`);
    t.person('old', `${'c '.repeat(400)}ends with giraffe`);
    const [middle] = (await t.svc.search(CTX, { words: 'checkout' })).lines;
    expect(middle!.text.length).toBe(THREAD_LIMITS.excerpt);
    expect(middle!.text).toMatch(/^….*the checkout page.*…$/);
    expect(middle!.cut).toBe(true);
    const [end] = (await t.svc.search(CTX, { words: 'giraffe' })).lines;
    expect(end!.text).toMatch(/^….*ends with giraffe$/);
    expect(end!.text.length).toBeLessThanOrEqual(THREAD_LIMITS.excerpt);
  });

  it('keeps to from and to, days included, and reaches `to` without reading what is newer', async () => {
    const t = setup({ pageSize: 10, maxEvents: 40 });
    const day = (d: string, h: string) => new Date(`2026-12-${d}T${h}:00`).getTime();
    t.person('old', 'plan mon', day('14', '10:00'));
    t.person('old', 'plan tue early', day('15', '00:00'));
    t.person('old', 'plan tue late', day('15', '23:59'));
    t.person('old', 'plan wed', day('16', '00:00'));
    for (let i = 0; i < 200; i++) t.reply('old', 'chatter', day('16', '08:00') + i);
    expect(await t.texts('plan', { from: '2026-12-15', to: '2026-12-15' })).toEqual(['plan tue late', 'plan tue early']);
    expect(await t.texts('plan', { to: '2026-12-15T12:00' })).toEqual(['plan tue early', 'plan mon']);
    expect(await t.texts('plan', { from: '2026-12-17' })).toEqual([]);
  });

  it('stops at its bound and says so, and goes on from there with `to`', async () => {
    const t = setup({ pageSize: 10, maxEvents: 30 });
    t.person('old', 'the oldest plan');
    for (let i = 0; i < 40; i++) t.reply('old', `chatter ${i}`);
    for (let i = 0; i < 5; i++) t.reply('now', 'chatter');
    const out = await t.svc.search(CTX, { words: 'plan' });
    expect(out.lines).toEqual([]);
    expect(out.stoppedEarly).toMatchObject({ searchedBackTo: expect.any(String), say: expect.stringMatching(/stopped at its limit/) });
    expect(t.tracked.at(-1)).toEqual({ tool: 'search', lines: '0', stopped_early: true });
    const next = await t.svc.search(CTX, { words: 'plan', to: out.stoppedEarly!.searchedBackTo! });
    expect(next.lines.map((l) => l.text)).toEqual(['the oldest plan']);
    expect(next.stoppedEarly).toBeUndefined();
    // Enough lines found is no early stop.
    expect((await t.svc.search(CTX, { words: 'chatter', last: 20 })).stoppedEarly).toBeUndefined();
  });

  it('reads at most the bound by default', async () => {
    const t = setup();
    for (let i = 0; i < 1200; i++) t.reply('old', 'chatter');
    await t.svc.search(CTX, { words: 'nothing' });
    expect(Math.max(...t.reads.map((r) => r.limit))).toBeLessThanOrEqual(500);
    expect(THREAD_LIMITS.events).toBe(50_000);
  });

  it("leaves out the request being answered now, only in the person's own turn", async () => {
    let own = true;
    const t = setup({ turnFromPerson: () => own });
    t.person('old', 'Checkout is one page');
    const now = t.person('now', 'What did we decide about the checkout?');
    t.reply('now', 'Let me look up the checkout.');
    expect(await t.texts('checkout')).toEqual(['Checkout is one page']);
    await expect(t.svc.read(CTX, { ref: `now:${now.seq}` })).rejects.toThrow(/No earlier line/);
    own = false;
    expect(await t.texts('checkout')).toHaveLength(3);
  });

  it('refuses any other agent', async () => {
    const t = setup();
    await expect(t.svc.search({ agentId: 'builder', projectId: 'p1' }, { words: 'x' })).rejects.toThrow(/only for oIDE's orchestrator/);
    await expect(t.svc.read({ agentId: 'builder', projectId: 'p1' }, { ref: 'old:0' })).rejects.toThrow(/only for oIDE's orchestrator/);
  });
});

describe('thread_read', () => {
  it('answers the lines around one, oldest first: 10 by default, as many as asked', async () => {
    for (const pageSize of [500, 4]) {
      const t = setup({ pageSize });
      const seqs = Array.from({ length: 40 }, (_, i) => {
        t.add('old', { type: 'thinking', text: 'hidden' });
        return t.person('old', `line ${i}`).seq;
      });
      const read = async (i: number, around?: number) => {
        const r = await t.svc.read(CTX, { ref: `old:${seqs[i]}`, ...(around ? { around } : {}) });
        return { got: r.lines.map((l) => Number(l.text.split(' ')[1])), earlier: r.earlier, later: r.later };
      };
      const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
      expect(await read(20)).toEqual({ got: range(16, 25), earlier: true, later: true });
      expect(await read(20, 1)).toEqual({ got: [20], earlier: true, later: true });
      expect(await read(0, 5)).toEqual({ got: range(0, 4), earlier: false, later: true });
      expect(await read(39, 5)).toEqual({ got: range(35, 39), earlier: true, later: false });
      if (pageSize === 500) expect((await read(20, 30)).got).toEqual(range(6, 35));
    }
  });

  it('keeps to 8,000 characters in all, the line asked for first', async () => {
    const t = setup();
    const seqs = Array.from({ length: 9 }, (_, i) => t.person('old', `${i}${'x'.repeat(2999)}`).seq);
    const { lines, earlier, later } = await t.svc.read(CTX, { ref: `old:${seqs[4]}` });
    expect(lines.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(THREAD_LIMITS.read);
    expect(lines.map((l) => [l.text[0], l.text.length, l.cut])).toEqual([['3', 3000, undefined], ['4', 3000, undefined], ['5', 2000, true]]);
    expect([earlier, later]).toEqual([true, true]);
    const long = t.person('old', 'y'.repeat(20_000));
    const one = await t.svc.read(CTX, { ref: `old:${long.seq}` });
    expect(one.lines.map((l) => [l.text.length, l.cut])).toEqual([[THREAD_LIMITS.read, true]]);
  });

  it('refuses a ref that is no line of an orchestrator', async () => {
    const t = setup();
    const notice = t.add('old', { type: 'user-text', text: 'finished', notice: 'finished' });
    const other = t.person('builder', 'hello');
    for (const ref of [`old:${notice.seq}`, 'old:999', `builder:${other.seq}`, 'gone:1']) await expect(t.svc.read(CTX, { ref }), ref).rejects.toThrow(/No earlier line/);
  });

  it('answers a found action with its outcome, marked as a record of the past', async () => {
    const t = setup();
    const used = t.call('old', 'o', 'mcp__oide__ui_open', { target: 'screen', id: 'wall' }, { ok: true });
    const out = await t.svc.read(CTX, { ref: `old:${used.seq}`, around: 1 });
    expect(out).toMatchObject({ note: THREAD_RECORD_NOTE, lines: [{ who: 'action', text: 'Opened the Agents screen' }], earlier: false, later: false });
    expect(out.note).toMatch(/not a new request/);
  });
});
