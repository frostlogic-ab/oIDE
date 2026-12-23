import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { THREAD_RECORD_NOTE, TOPIC_LIMITS, type AgentEventDraft, type AgentSpecInput } from '@oide/protocol';
import { openStore, type Store } from '@oide/store';
import { OrchestratorTopicsService, type OrchestratorTopicsDeps } from './orchestrator-topics.js';

/** The person's topics, on a real store: the orchestrator agent `one`, and `two`, which takes over later. */

const ORCH = { agentId: 'one' };
const stores: Store[] = [];
const dirs: string[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setup(deps: Partial<OrchestratorTopicsDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oide-topics-'));
  dirs.push(dir);
  const store = openStore(':memory:');
  stores.push(store);
  const project = store.projects.open('/shop', { name: 'shop' });
  let clock = 0;
  const agent = (id: string) =>
    store.agents.insert({ id, projectId: project.id, status: 'stopped', createdAt: ++clock, spec: { kind: 'orchestrator', projectId: project.id, title: id, goal: 'x', strategy: { kind: 'single', lead: { model: 'sonnet' } } } as AgentSpecInput });
  agent('one');
  const add = (draft: AgentEventDraft, agentId = 'one') => store.events.appendDraft(agentId, draft, undefined, (clock += 10)).seq;
  const person = (text: string, agentId?: string) => add({ type: 'user-text', text }, agentId);
  const reply = (text: string, agentId?: string) => add({ type: 'assistant-text', text }, agentId);
  const turn = { person: true };
  const began: number[] = [];
  const log: string[] = [];
  const file = join(dir, 'orchestrator', 'topics.json');
  const make = () =>
    new OrchestratorTopicsService({
      file,
      isOrchestrator: (id) => id === 'one' || id === 'two',
      turnFromPerson: () => turn.person,
      agents: () => store.agents.idsOfKind('orchestrator'),
      events: (id, opts) => store.events.list(id, opts),
      began: () => void began.push(clock),
      log: (m) => void log.push(m),
      now: () => clock,
      ...deps,
    });
  const saved = () => JSON.parse(readFileSync(file, 'utf8')) as { topics: Array<{ id: string; title: string; usedAt: number; parts: unknown[] }> };
  return { svc: make(), make, agent, person, reply, add, turn, began, log, file, saved };
}

describe('OrchestratorTopicsService (topic_set)', () => {
  it('A, then B, then back to A: two topics, each from the message that began it to the one that ended it', () => {
    const t = setup();
    const a = t.person('Design the checkout page');
    // The tool is called in the middle of the turn: the topic begins at the message.
    t.reply('Looking.');
    expect(t.svc.set(ORCH, { title: 'Checkout page' })).toEqual({ ok: true, topic: { id: 't1', title: 'Checkout page' } });
    const aEnd = t.reply('Shall I use one page?');
    const b = t.person('Is CI red?');
    t.svc.set(ORCH, { title: 'CI on main' });
    const bEnd = t.reply('It is green.');
    const back = t.person('Yes, one page');
    const answer = t.svc.set(ORCH, { title: 'Checkout page design', returnTo: 't1' });
    t.reply('Started.');

    expect(answer).toEqual({
      ok: true,
      topic: { id: 't1', title: 'Checkout page design' },
      note: THREAD_RECORD_NOTE,
      lines: [
        expect.objectContaining({ who: 'person', text: 'Design the checkout page', ref: `one:${a}` }),
        expect.objectContaining({ who: 'reply', text: 'Looking.' }),
        expect.objectContaining({ who: 'reply', text: 'Shall I use one page?', ref: `one:${aEnd}` }),
      ],
    });
    const { current, others } = t.svc.recent();
    expect(current).toMatchObject({ id: 't1', parts: [{ agentId: 'one', from: a, to: b - 1 }, { agentId: 'one', from: back }] });
    expect(others).toEqual([{ id: 't2', title: 'CI on main', usedAt: expect.any(Number), parts: [{ agentId: 'one', from: b, to: bEnd }] }]);
    expect(b - 1).toBe(aEnd);
    // Only a new topic may renew the session after its turn.
    expect(t.began).toHaveLength(2);
    // The same after a restart.
    expect(t.make().recent()).toEqual({ current, others });
  });

  it('keeps no thread text in the file', () => {
    const t = setup();
    for (const [said, title] of [['The secret is marzipan', 'One'], ['Another marzipan', 'Two']] as const) {
      t.person(said);
      t.svc.set(ORCH, { title });
      t.reply('Marzipan noted');
    }
    t.person('marzipan again');
    expect(JSON.stringify(t.svc.set(ORCH, { title: 'One', returnTo: 't1' }))).toContain('marzipan');
    expect(readFileSync(t.file, 'utf8')).not.toMatch(/marzipan/i);
    expect(Object.keys(t.saved().topics[0]!).sort()).toEqual(['id', 'parts', 'title', 'usedAt']);
  });

  it('the 31st drops the one that was not used longest', () => {
    const t = setup();
    for (let i = 1; i <= TOPIC_LIMITS.topics; i++) {
      t.person(`ask ${i}`);
      t.svc.set(ORCH, { title: `Topic ${i}` });
    }
    // The oldest is used again, so the second is the one to go.
    t.person('back');
    t.svc.set(ORCH, { title: 'Topic 1', returnTo: 't1' });
    t.person('ask 31');
    t.svc.set(ORCH, { title: 'Topic 31' });
    const ids = t.saved().topics.map((x) => x.id);
    expect(ids).toHaveLength(TOPIC_LIMITS.topics);
    expect(ids).not.toContain('t2');
    expect(ids.slice(-2)).toEqual(['t1', 't31']);
    expect(t.svc.recent().others.map((x) => x.id).slice(0, 2)).toEqual(['t1', 't30']);
  });

  it('is refused in a turn a notice started, and for any other agent', () => {
    const t = setup();
    t.person('Design the checkout page');
    expect(() => t.svc.set({ agentId: 'agt-builder' }, { title: 'Mine' })).toThrow(/only for oIDE's orchestrator/);
    t.turn.person = false;
    expect(() => t.svc.set(ORCH, { title: 'A notice' })).toThrow(/did not start this turn/);
    expect(t.svc.recent()).toEqual({ others: [] });
    expect(t.began).toEqual([]);
  });

  it('starts empty with a file that does not read, and keeps the topics that do', () => {
    const t = setup();
    mkdirSync(join(t.file, '..'), { recursive: true });
    writeFileSync(t.file, '{ not json');
    expect(t.svc.recent()).toEqual({ others: [] });
    expect(t.log).toHaveLength(1);
    t.person('Go on');
    expect(t.svc.set(ORCH, { title: 'New' }).topic.id).toBe('t1');
    writeFileSync(t.file, JSON.stringify({ version: 1, topics: [{ id: 'nope' }, { id: 't7', title: 'Kept', usedAt: 1, parts: [{ agentId: 'one', from: 0 }] }, 3] }));
    expect(t.make().recent().current).toMatchObject({ id: 't7' });
  });

  it('two topics in one message both have that turn, and the last one is current', () => {
    const t = setup();
    const said = t.person('Design the checkout page, and why is CI red?');
    t.svc.set(ORCH, { title: 'Checkout page' });
    const now = t.reply('Started the design.');
    t.svc.set(ORCH, { title: 'CI on main' });
    t.reply('It is a flaky test.');
    expect(t.svc.parts('t1')).toEqual([{ agentId: 'one', from: said, to: now }]);
    expect(t.svc.recent().current).toMatchObject({ id: 't2', parts: [{ agentId: 'one', from: said }] });
    // Back within the same turn: one part that goes on.
    t.svc.set(ORCH, { title: 'Checkout page', returnTo: 't1' });
    expect(t.svc.recent().current).toMatchObject({ id: 't1', parts: [{ agentId: 'one', from: said }] });
  });

  it('the current topic again, or the title of a kept one, makes no second topic; an unknown id lists the kept ones', () => {
    const t = setup();
    const a = t.person('Checkout');
    t.svc.set(ORCH, { title: 'Checkout page' });
    t.person('And the button');
    expect(t.svc.set(ORCH, { title: 'Checkout button', returnTo: 't1' })).toEqual({ ok: true, topic: { id: 't1', title: 'Checkout button' } });
    expect(t.svc.recent()).toMatchObject({ current: { parts: [{ agentId: 'one', from: a }] }, others: [] });
    t.person('CI?');
    t.svc.set(ORCH, { title: 'CI' });
    t.person('The button');
    expect(t.svc.set(ORCH, { title: 'checkout BUTTON' }).topic.id).toBe('t1');
    expect(() => t.svc.set(ORCH, { title: 'x', returnTo: 't9' })).toThrow(/No such topic.*"t1".*"t2"/);
    expect(t.began).toHaveLength(2);
  });

  it('goes on in the agent that takes over, and ends there', () => {
    const t = setup();
    const a = t.person('Checkout');
    t.svc.set(ORCH, { title: 'Checkout page' });
    const aEnd = t.reply('On it.');
    t.agent('two');
    const first = t.person('Go on', 'two');
    expect(t.svc.recent().current!.parts).toEqual([{ agentId: 'one', from: a }, { agentId: 'two', from: 0 }]);
    const b = t.person('CI?', 'two');
    t.svc.set({ agentId: 'two' }, { title: 'CI' });
    expect(t.svc.parts('t1')).toEqual([{ agentId: 'one', from: a, to: aEnd }, { agentId: 'two', from: 0, to: first }]);
    expect(t.svc.recent().current!.parts).toEqual([{ agentId: 'two', from: b }]);
  });

  it("answers a topic's newest lines, over pages, in at most 3,000 characters", () => {
    const t = setup({ pageSize: 3 });
    for (let i = 0; i < 12; i++) {
      t.person(`ask ${i} ${'a'.repeat(200)}`);
      if (!i) t.svc.set(ORCH, { title: 'Long' });
      t.reply(`answer ${i} ${'b'.repeat(200)}`);
    }
    t.person('CI?');
    t.svc.set(ORCH, { title: 'CI' });
    t.reply('Green.');
    t.person('Back');
    const { lines } = t.svc.set(ORCH, { title: 'Long', returnTo: 't1' });
    expect(JSON.stringify(lines).length).toBeLessThanOrEqual(TOPIC_LIMITS.lines);
    expect(lines!.length).toBeGreaterThan(5);
    expect(lines!.at(-1)!.text).toMatch(/^answer 11/);
    expect(JSON.stringify(lines)).not.toMatch(/Green|Back|ask 0 /);
  });
});
