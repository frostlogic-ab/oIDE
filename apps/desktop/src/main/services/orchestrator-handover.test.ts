import { afterEach, describe, expect, it } from 'vitest';
import {
  HANDOVER_LIMITS,
  ORCHESTRATOR_CHANGES_END,
  ORCHESTRATOR_HANDOVER_START,
  ORCHESTRATOR_HELLO,
  ORCHESTRATOR_QUIET_REPLY,
  ORCHESTRATOR_RESTART_NOTE,
  orchestratorChangesBlock,
  orchestratorKeptBlock,
  type AgentEventDraft,
  type AgentSpecInput,
  type AgentStatus,
  type AgentSummary,
  type OrchestratorPlans,
  type OrchestratorTopic,
  type PlanStepState,
} from '@oide/protocol';
import { openStore, type Store } from '@oide/store';
import { OrchestratorHandoverService, type OrchestratorHandoverDeps } from './orchestrator-handover.js';

/** The handover note, on a real store: an archived orchestrator agent (`old`) and the live one (`now`). */

const stores: Store[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

const plans = (...states: PlanStepState[]): OrchestratorPlans => ({
  activeId: 'plan-1',
  plans: [{ id: 'plan-1', title: 'Todo app', artifacts: [], steps: states.map((state, i) => ({ name: `Step ${i + 1}`, state })), current: 0, createdAt: 0, updatedAt: 0, ended: false, revision: 0, changed: [] }],
});
const agent = (id: string, status: AgentStatus, over: Partial<AgentSummary> = {}) => ({ id, title: `Title of ${id}`, status, updatedAt: 1, ...over }) as AgentSummary;

function setup(deps: Partial<OrchestratorHandoverDeps> = {}) {
  const store = openStore(':memory:');
  stores.push(store);
  const project = store.projects.open('/shop', { name: 'shop' });
  ['old', 'now'].forEach((id, i) =>
    store.agents.insert({
      id,
      projectId: project.id,
      status: 'stopped',
      createdAt: i + 1,
      ...(id === 'old' ? { archivedAt: 5 } : {}),
      spec: { kind: 'orchestrator', projectId: project.id, title: id, goal: 'x', strategy: { kind: 'single', lead: { model: 'sonnet' } } } as AgentSpecInput,
    }),
  );
  let clock = new Date('2026-12-23T09:00:00').getTime();
  const add = (agentId: string, draft: AgentEventDraft) => store.events.appendDraft(agentId, draft, undefined, (clock += 1_000));
  const person = (agentId: string, text: string) => add(agentId, { type: 'user-text', text });
  const reply = (agentId: string, text: string) => add(agentId, { type: 'assistant-text', text });
  const svc = new OrchestratorHandoverService({
    agents: () => store.agents.idsOfKind('orchestrator'),
    events: (id, opts) => store.events.list(id, opts),
    plans: () => ({ activeId: null, plans: [] }),
    handedOff: { has: () => true },
    summaries: () => [],
    wishes: () => [],
    ...deps,
  });
  return { svc, add, person, reply };
}

describe('OrchestratorHandoverService', () => {
  it("leaves out notices, quiet replies and oIDE's own blocks, and keeps the words they came with", () => {
    const t = setup();
    t.person('now', ORCHESTRATOR_HELLO);
    t.add('now', { type: 'user-text', text: 'NOTICE merged', notice: 'event' } as AgentEventDraft);
    t.add('now', { type: 'user-text', text: 'FROM OIDE', origin: 'oide' } as AgentEventDraft);
    t.reply('now', ORCHESTRATOR_QUIET_REPLY);
    t.person('now', [ORCHESTRATOR_RESTART_NOTE, orchestratorChangesBlock('Max running is now 5'), orchestratorKeptBlock([{ kind: 'merged', agent: { agentId: 'a', title: 'Kept title' } }]), 'Open the Wall'].join('\n\n'));
    t.add('now', { type: 'thinking', text: 'THOUGHT' } as AgentEventDraft);
    t.reply('now', 'Done. Shall I start the design?');
    const note = t.svc.note();
    expect(note).toMatch(/Person \(already handled\): Open the Wall\n- \S+ You: Done\. Shall I start the design\?\n/);
    for (const gone of [ORCHESTRATOR_HELLO, 'NOTICE', 'FROM OIDE', ORCHESTRATOR_QUIET_REPLY, 'Your CLI exited', 'Max running is now 5', 'Kept title', 'THOUGHT']) expect(note, gone).not.toContain(gone);
  });

  it('a note sent before is no part of the next one', () => {
    const t = setup();
    t.person('now', 'First');
    t.reply('now', 'Shall I?');
    t.person('now', `${t.svc.note()}\n\nyes, do that`);
    const note = t.svc.note();
    expect(note.split(ORCHESTRATOR_HANDOVER_START)).toHaveLength(2);
    expect(note).toContain('Person (already handled): yes, do that');
  });

  it('leaves out a finished plan, and gives an open one with its current step', () => {
    expect(setup({ plans: () => plans('done', 'skipped') }).svc.note()).not.toContain('Todo app');
    expect(setup({ plans: () => ({ ...plans('todo'), activeId: null }) }).svc.note()).not.toContain('Todo app');
    const note = setup({ plans: () => plans('doing', 'todo') }).svc.note();
    expect(note).toContain('"Todo app" (id plan-1');
    expect(note).toContain('doing, the current step: "Step 1"');
  });

  it('gives the handed-off work that still runs, newest first; not ended or archived agents, nor work it did not hand off', () => {
    const all = [
      agent('a-run', 'running', { artifactId: 'art-1' }),
      agent('a-review', 'ready-for-review', { updatedAt: 9 }),
      agent('a-stopped', 'stopped'),
      agent('a-error', 'error'),
      agent('a-done', 'done'),
      agent('a-gone', 'running', { archived: { at: 1, reason: 'merged' } as AgentSummary['archived'] }),
      agent('b-other', 'running'),
    ];
    const note = setup({ summaries: () => all, handedOff: { has: (id) => id.startsWith('a-') } }).svc.note();
    expect(note.split('\n').filter((l) => l.startsWith('- agent'))).toEqual(['- agent a-review, ready-for-review: "Title of a-review"', '- agent a-run on artifact art-1, running: "Title of a-run"']);
  });

  it('gives the wishes', () => {
    expect(setup({ wishes: () => [{ id: 'w2', text: 'Call me Sam' }] }).svc.note()).toContain('- w2: Call me Sam');
  });

  it('is due for the renewed agent until it was sent, also after oIDE restarts', () => {
    const store = openStore(':memory:');
    stores.push(store);
    const run = () => setup({ kv: store.ui.kv }).svc;
    const first = run();
    expect(first.pending('now')).toBeUndefined();
    first.renewed('now');
    expect(first.pending('old')).toBeUndefined();
    expect(first.pending('now')?.block).toContain(ORCHESTRATOR_HANDOVER_START);
    // Asked for, but the send failed: still due, in the next run too.
    const second = run();
    second.pending('now')!.sent();
    expect(second.pending('now')).toBeUndefined();
    expect(run().pending('now')).toBeUndefined();
  });

  it('a note that cannot be written holds no message up, and stays due', () => {
    let broken = true;
    const log: string[] = [];
    const t = setup({
      wishes: () => {
        if (broken) throw new Error('disk');
        return [];
      },
      log: (m) => void log.push(m),
    });
    t.svc.renewed('now');
    expect(t.svc.pending('now')).toBeUndefined();
    expect(log).toHaveLength(1);
    broken = false;
    expect(t.svc.pending('now')?.block).toContain(ORCHESTRATOR_HANDOVER_START);
  });

  it('gives a short valid note for an empty thread', () => {
    const note = setup().svc.note();
    expect(note.startsWith(ORCHESTRATOR_HANDOVER_START)).toBe(true);
    expect(note.endsWith(ORCHESTRATOR_CHANGES_END)).toBe(true);
    expect(note).not.toContain('The last lines of the thread');
    expect(note.length).toBeLessThan(1_000);
  });

  it("gives the current topic's lines, the thread's last reply whatever its topic, and the other topics in a line", () => {
    const topic = (id: string, title: string, parts: OrchestratorTopic['parts']) => ({ id, title, usedAt: 1, parts });
    let topics: { current?: OrchestratorTopic; others: OrchestratorTopic[] } = { others: [] };
    const t = setup({ topics: () => topics, pageSize: 2 });
    const a = t.person('old', 'Checkout: one page.').seq;
    const aEnd = t.reply('old', 'Shall I design it?').seq;
    t.person('now', 'Why is CI red?');
    t.reply('now', 'A flaky test. Shall I fix it?');
    const back = t.person('now', 'Back to the checkout.').seq;
    topics = {
      current: topic('t1', 'Checkout page', [{ agentId: 'old', from: a, to: aEnd }, { agentId: 'now', from: back }]),
      others: [topic('t2', 'CI on main', [])],
    };
    const lines = t.svc.note().split('\n').map((l) => l.replace(/^- \S+ /, ''));
    // The turn that went back has no reply yet: the last one is of the other topic, in its place.
    expect(lines.slice(2, 8)).toEqual([
      'Person (already handled): Checkout: one page.',
      'You: Shall I design it?',
      'You: A flaky test. Shall I fix it?',
      'Person (already handled): Back to the checkout.',
      expect.stringMatching(/^Earlier topics/),
      't2: "CI on main"',
    ]);
    t.reply('now', 'One page, then.');
    const next = t.svc.note();
    expect(next).toContain('You: One page, then.');
    expect(next).not.toContain('flaky');
    topics = { others: [] };
    expect(t.svc.note()).toContain('Why is CI red?');
  });

  it('goes back over pages and into an earlier agent until it has the last six messages', () => {
    const t = setup({ pageSize: 4 });
    for (let i = 0; i < 9; i++) t.person('old', `old ${i}.`);
    t.reply('old', 'Old reply.');
    for (let i = 0; i < 2; i++) {
      t.person('now', `new ${i}.`);
      for (let n = 0; n < 6; n++) t.add('now', { type: 'user-text', text: 'x', notice: 'event' } as AgentEventDraft);
    }
    const note = t.svc.note();
    const order = ['old 5.', 'old 8.', 'Old reply.', 'new 0.', 'new 1.'].map((s) => note.indexOf(s));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(note.match(/Person \(already handled\): /g)!.length).toBeGreaterThanOrEqual(HANDOVER_LIMITS.messages);
  });
});
