import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSpecInput, AgentStatus, AgentSummary, Project } from '@oide/protocol';
import { defaultSettings, openStore } from '@oide/store';
import { AgentsService } from './agents.js';
import { FlowWaits, type FlowWaitKind } from './flow-waits.js';

/** Usage › Flow's waits inside a session: a running slot, a person's answer, a review. */

function timer(bootAt = 0) {
  let now = 1_000_000;
  const written: Array<[string, FlowWaitKind, number]> = [];
  const waits = new FlowWaits({
    note: (id, kind, ms) => void written.push([id, kind, ms]),
    bootAt,
    now: () => now,
  });
  let prev: AgentStatus | undefined;
  const move = (status: AgentStatus, s: { id?: string; createdAt?: number; reviewOf?: string } = {}) => {
    waits.status(
      {
        id: s.id ?? 'a1',
        status,
        createdAt: s.createdAt ?? now,
        ...(s.reviewOf ? { reviewOf: s.reviewOf } : {}),
      },
      prev,
    );
    prev = status;
  };
  return {
    waits,
    written,
    move,
    reset: () => void (prev = undefined),
    pass: (ms: number) => void (now += ms),
  };
}

describe('FlowWaits', () => {
  it('times a wait for a running slot from queued until it leaves the queue, and a resume queued again gets another', () => {
    const t = timer();
    t.move('queued');
    t.pass(90_000);
    t.move('starting');
    t.move('running');
    t.move('ready-for-review');
    // Sent back: queued behind Max running again.
    t.move('queued');
    t.pass(30_000);
    t.move('running');
    expect(t.written).toEqual([
      ['a1', 'slot_wait', 90_000],
      ['a1', 'slot_wait', 30_000],
    ]);
  });

  it('times a permission prompt or a question until the status moves on; one answered within a second writes nothing', () => {
    const t = timer();
    t.move('running');
    t.move('needs-permission');
    t.pass(120_000);
    t.move('running');
    t.move('needs-permission');
    t.pass(800);
    t.move('running');
    t.move('has-question');
    t.pass(5_000);
    t.move('queued');
    t.pass(2_000);
    t.move('running');
    expect(t.written).toEqual([
      ['a1', 'asked', 120_000],
      ['a1', 'asked', 5_000],
      ['a1', 'slot_wait', 2_000],
    ]);
  });

  it('writes a reviewer’s wait for a slot on its builder', () => {
    const t = timer();
    t.move('queued', { id: 'r1', reviewOf: 'b1' });
    t.pass(45_000);
    t.move('running', { id: 'r1', reviewOf: 'b1' });
    expect(t.written).toEqual([['b1', 'slot_wait', 45_000]]);
  });

  it('does not time a wait that began before this run started, nor one of an agent that left the Wall', () => {
    const t = timer(500_000);
    // Restored after a restart, already queued: its wait began before the restart.
    t.move('queued', { createdAt: 100 });
    t.pass(60_000);
    t.move('running', { createdAt: 100 });
    // Then removed while it waited.
    t.move('needs-permission', { createdAt: 100 });
    t.pass(60_000);
    t.waits.forget('a1');
    t.move('running', { createdAt: 100 });
    expect(t.written).toEqual([]);
  });

  it('writes a review’s time on its builder, but not a cancelled one or one under a second', () => {
    const t = timer();
    t.waits.reviewEnded({ builderId: 'b1', outcome: 'pass', ms: 300_000 });
    t.waits.reviewEnded({ builderId: 'b1', outcome: 'no_verdict', ms: 40_000 });
    t.waits.reviewEnded({ builderId: 'b1', outcome: 'cancelled', ms: 40_000 });
    t.waits.reviewEnded({ builderId: 'b1', outcome: 'fail', ms: 999 });
    expect(t.written).toEqual([
      ['b1', 'review_done', 300_000],
      ['b1', 'review_done', 40_000],
    ]);
  });
});

describe('AgentsService writes the waits as flow events (branch work only)', () => {
  afterEach(() => void vi.useRealTimers());

  function setup() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(10_000_000);
    const db = openStore(':memory:');
    const project = { ...db.projects.open('/code/demo', { name: 'demo' }), trusted: true } as Project;
    const settings = defaultSettings();
    const svc = new AgentsService({
      ctx: {
        log: { debug() {}, info() {}, warn() {}, error() {} },
        emit: () => true,
        userDataDir: '/app-data',
        agentEvents: { push() {} },
        roots: { add: () => {}, remove: () => {}, list: () => [] },
        getWindow: () => undefined,
      } as never,
      store: db,
      settings: { get: () => settings, onChange: () => () => {}, forProject: async () => settings } as never,
      modelKeys: {} as never,
      worktrees: {} as never,
      mcp: {} as never,
      projects: {
        get: (id: string) => (id === project.id ? project : undefined),
        require: () => project,
      } as never,
      cli: {} as never,
      platform: { notify() {} } as never,
    });
    const onSummary = (s: AgentSummary) =>
      (svc as unknown as { onSummary(s: AgentSummary): void }).onSummary(s);
    const agent = (id: string, spec: Partial<AgentSpecInput> = {}) => {
      db.agents.insert({
        id,
        projectId: project.id,
        spec: {
          projectId: project.id,
          title: id,
          goal: 'Do it',
          strategy: { kind: 'single', lead: { model: 'sonnet' } },
          ...spec,
        } as never,
        status: 'queued',
      });
      const summary = {
        id,
        projectId: project.id,
        title: id,
        status: 'queued',
        workIn: spec.workIn ?? 'worktree-from-main',
        model: 'sonnet',
        mode: 'default',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...(spec.reviewOf ? { reviewOf: spec.reviewOf } : {}),
      } as AgentSummary;
      return (status: AgentStatus, ms = 0) => {
        vi.setSystemTime(Date.now() + ms);
        onSummary({ ...summary, status, updatedAt: Date.now() });
      };
    };
    const waits = (id: string) =>
      db.flow
        .forAgent(id)
        .filter((e) => e.kind !== 'started')
        .map((e) => [e.kind, e.value]);
    return { svc, db, agent, waits };
  }

  it('With Max running 1, a builder that waited 90 s for a slot gets one slot_wait of 90 000; a 2-minute prompt one asked of 120 000', () => {
    const t = setup();
    const b = t.agent('b1');
    b('queued');
    b('starting', 90_000);
    b('running');
    b('needs-permission', 1_000);
    b('running', 120_000);
    b('needs-permission');
    b('running', 500);
    expect(t.waits('b1')).toEqual([
      ['slot_wait', 90_000],
      ['asked', 120_000],
    ]);
  });

  it('a reviewer’s slot wait and its review time go on the builder; the reviewer itself has none', () => {
    const t = setup();
    t.agent('b1');
    const r = t.agent('r1', { reviewOf: 'b1' });
    r('queued');
    r('running', 30_000);
    r('has-question', 5_000);
    r('running', 5_000);
    t.svc.flowWaits.reviewEnded({ builderId: 'b1', outcome: 'pass', ms: 200_000 });
    expect(t.waits('b1')).toEqual([
      ['slot_wait', 30_000],
      ['review_done', 200_000],
    ]);
    expect(t.db.flow.forAgent('r1')).toEqual([]);
  });

  it('artifact agents and agents in the project folder have no flow events', () => {
    const t = setup();
    for (const [id, spec] of [
      ['in-folder', { workIn: 'project-folder' }],
      ['artifact', { workIn: 'artifact-folder', artifactId: 'art-1' }],
    ] as const) {
      const a = t.agent(id, spec as Partial<AgentSpecInput>);
      a('queued');
      a('running', 90_000);
      a('needs-permission');
      a('running', 120_000);
      expect(t.db.flow.forAgent(id)).toEqual([]);
    }
  });
});
