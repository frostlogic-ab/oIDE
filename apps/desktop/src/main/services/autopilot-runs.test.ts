import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AutopilotRuns, dispatchUnrecordedMs, type FlowDispatch, type FlowEventKind, type LineRun } from '@oide/protocol';
import { openStore, type FlowEvent } from '@oide/store';
import { autopilotRuns, lineRuns, type LineAgent } from './autopilot-runs.js';

const M = 60_000;
const T0 = 1_800_000_000_000;
/** Minutes after T0. */
const at = (min: number) => T0 + min * M;

type Ev = [FlowEventKind, number, number?];
/** A trail: `[kind, minute, value]`, with value in minutes for timed kinds (setup, slot_wait, review_done, asked). */
function trail(agentId: string, list: Ev[], opts: { projectId?: string; boardId?: string; cardId?: string; landing?: FlowEvent['landing']; dispatch?: FlowDispatch['ms'] } = {}): FlowEvent[] {
  const timed = new Set<FlowEventKind>(['setup', 'slot_wait', 'review_done', 'asked']);
  return list.map(([kind, min, value]) => ({
    agentId,
    projectId: opts.projectId ?? 'p1',
    kind,
    at: at(min),
    ...(value !== undefined ? { value: timed.has(kind) ? value * M : value } : {}),
    ...(kind === 'card_approved' || kind === 'card_started' ? { boardId: opts.boardId ?? 'b1', cardId: opts.cardId ?? `c-${agentId}` } : {}),
    ...(kind === 'merged' && opts.landing ? { landing: opts.landing } : {}),
    ...(kind === 'card_approved' && opts.dispatch ? { dispatch: { ms: opts.dispatch } } : {}),
  }));
}

function agent(id: string, opts: { projectId?: string; title?: string; by?: 'autopilot' | 'schedule' | 'hand'; cardTitle?: string; provider?: 'claude' | 'codex' } = {}): LineAgent {
  const by = opts.by ?? 'autopilot';
  return {
    id,
    projectId: opts.projectId ?? 'p1',
    title: opts.title ?? `Agent ${id}`,
    spec: {
      ...(opts.provider ? { provider: opts.provider } : {}),
      workIn: 'worktree-from-main',
      ...(by === 'autopilot' ? { autopilot: { boardId: 'b1', cardId: `c-${id}`, ...(opts.cardTitle ? { cardTitle: opts.cardTitle } : {}) } } : {}),
      ...(by === 'schedule' ? { schedule: 'sch-1' } : {}),
    },
  };
}

const range = { from: at(0), to: at(10_000), now: at(10_000) };

/** Approved → merged after one checks send-back and one review send-back. */
const loops: Ev[] = [
  ['card_approved', 0],
  ['card_started', 0],
  ['slot_wait', 10, 5],
  ['setup', 13, 3],
  ['started', 13],
  ['submitted', 40],
  ['checks_done', 50],
  ['sent_back', 51, 0],
  ['submitted', 70],
  ['checks_done', 78],
  ['review_done', 90, 12],
  ['sent_back', 91, 1],
  ['submitted', 110],
  ['checks_done', 118],
  ['review_done', 128, 10],
  ['gate_verified', 129, 2],
  ['merged', 150, 1000],
];

const sum = (r: LineRun) => Object.values(r.msByNode).reduce((a, b) => a + b, 0);
const edge = (out: AutopilotRuns, id: string) => out.edges.find((e) => e.id === id)?.n ?? 0;

describe('lineRuns', () => {
  it('a run approved → merged after a checks and a review send-back: stages add up to its lead time, both loops counted', () => {
    const out = lineRuns(trail('a1', loops), [agent('a1', { cardTitle: 'Retry flaky tests' })], range);
    expect(AutopilotRuns.parse(out)).toEqual(out);
    expect(out.runs).toHaveLength(1);
    const r = out.runs[0]!;
    expect(r).toMatchObject({ outcome: 'merged', gate: 'verified', rounds: 2, startedBy: 'autopilot', provider: 'claude', boardId: 'b1', cardId: 'c-a1', approvedAt: at(0), startedAt: at(13), endedAt: at(150) });
    expect(r.sentBack).toEqual({ checks: 1, review: 1, conflicts: 0, unknown: 0 });
    expect(r.leadMs).toBe(150 * M);
    expect(sum(r)).toBe(r.leadMs);
    expect(r.msByNode).toEqual({ dispatch: 10 * M, setup: 3 * M, build: 68 * M, checks: 26 * M, review: 22 * M, landing: 21 * M });
    expect(r.steps.map((s) => `${s.node}:${s.kind}`)).toEqual([
      'approved:flow', 'dispatch:flow', 'setup:flow', 'build:flow', 'checks:flow', 'build:send_back', 'checks:flow', 'review:flow', 'build:send_back', 'checks:flow', 'review:flow', 'verified:flow', 'landing:flow', 'shipped:flow',
    ]);
    expect(r.steps.find((s) => s.node === 'landing')?.ms).toBe(21 * M);
    expect(edge(out, 'checks-build')).toBe(1);
    expect(edge(out, 'review-build')).toBe(1);
    // Flow edges once per run, however often it went through them.
    expect(edge(out, 'build-checks')).toBe(1);
    expect(edge(out, 'landing-shipped')).toBe(1);
    expect(out.outcomes).toEqual({ merged: 1, discarded: 0, archived: 0, open: 0 });
    expect(out.nodes.build).toEqual({ runs: 1, medianMs: 68 * M, p90Ms: 68 * M });
    expect(out.nodes.shipped).toEqual({ runs: 1 });
    expect(out.nodes.needs_you).toBeUndefined();
  });

  it('a run discarded while it needed the person is cut at the discard', () => {
    const ev = trail('a2', [['card_approved', 0], ['started', 5], ['submitted', 30], ['checks_done', 40], ['gate_needs_person', 41, 0], ['discarded', 100]]);
    const out = lineRuns(ev, [agent('a2')], range);
    const r = out.runs[0]!;
    expect(r).toMatchObject({ outcome: 'discarded', gate: 'needs_person', endedAt: at(100), leadMs: 100 * M, rounds: 0 });
    expect(r.msByNode).toEqual({ dispatch: 5 * M, build: 26 * M, checks: 10 * M, needs_you: 59 * M });
    expect(r.steps.map((s) => s.node)).toEqual(['approved', 'dispatch', 'build', 'checks', 'needs_you', 'closed']);
    expect(r.steps.at(-1)?.kind).toBe('close');
    expect(edge(out, 'checks-needs_you')).toBe(1);
    expect(edge(out, 'needs_you-closed')).toBe(1);
    expect(out.outcomes.discarded).toBe(1);
  });

  it('an open run is cut at now; feedback after a hand-over goes back to build', () => {
    const ev = trail('a3', [['card_approved', 0], ['started', 10], ['submitted', 50], ['gate_failed', 60, 0], ['feedback_sent', 80]]);
    const out = lineRuns(ev, [agent('a3')], { ...range, now: at(200) });
    const r = out.runs[0]!;
    expect(r.outcome).toBe('open');
    expect(r.endedAt).toBeUndefined();
    expect(r.gate).toBe('failed');
    expect(r.leadMs).toBe(200 * M);
    expect(sum(r)).toBe(200 * M);
    expect(r.msByNode).toEqual({ dispatch: 10 * M, build: 170 * M, needs_you: 20 * M });
    expect(r.steps.at(-1)).toEqual({ node: 'build', kind: 'feedback', at: at(80), ms: 120 * M });
    expect(edge(out, 'needs_you-build')).toBe(1);
    expect(out.outcomes.open).toBe(1);
  });

  it('an open run never started yet waits in dispatch until now', () => {
    const out = lineRuns(trail('q', [['card_approved', 0], ['card_started', 0]]), [agent('q')], { ...range, now: at(30) });
    expect(out.runs[0]!.msByNode).toEqual({ dispatch: 30 * M });
    expect(out.runs[0]!.steps.at(-1)).toMatchObject({ node: 'dispatch', ms: 30 * M });
  });

  it('a run recorded before sent_back existed puts its gate rounds under unknown', () => {
    const ev = trail('a4', [['started', 0], ['submitted', 10], ['submitted', 20], ['gate_verified', 30, 2], ['merged', 40]]);
    const r = lineRuns(ev, [agent('a4')], range).runs[0]!;
    expect(r.sentBack).toEqual({ checks: 0, review: 0, conflicts: 0, unknown: 2 });
    expect(r.rounds).toBe(2);
    expect(r.leadMs).toBe(40 * M);
    expect(r.approvedAt).toBeUndefined();
  });

  it('a landing that spent time out counts a retry; a conflicts send-back in landing is one too', () => {
    const out = lineRuns(
      [
        ...trail('r1', [['started', 0], ['submitted', 10], ['gate_verified', 20, 0], ['merged', 40]], { landing: { ms: { waiting: 5 * M, out: 10 * M, merging: 5 * M }, holds: {}, checkRuns: 1 } }),
        ...trail('r2', [['started', 0], ['submitted', 10], ['gate_verified', 20, 0], ['sent_back', 25, 2], ['submitted', 30], ['gate_verified', 35, 1], ['merged', 40]]),
      ],
      [agent('r1'), agent('r2')],
      range,
    );
    expect(edge(out, 'landing-build')).toBe(2);
    const r2 = out.runs.find((r) => r.agentId === 'r2')!;
    expect(r2.sentBack).toEqual({ checks: 0, review: 0, conflicts: 1, unknown: 0 });
    expect(r2.steps.map((s) => `${s.node}:${s.kind}`)).toContain('build:retry');
  });

  it('leaves hand-started and scheduled runs out by default and keeps them with any', () => {
    const ev = [...trail('auto', loops), ...trail('hand', [['started', 0], ['merged', 30]]), ...trail('sched', [['started', 0], ['merged', 20]])];
    const agents = [agent('auto'), agent('hand', { by: 'hand' }), agent('sched', { by: 'schedule' })];
    expect(lineRuns(ev, agents, range).runs.map((r) => r.agentId)).toEqual(['auto']);
    const any = lineRuns(ev, agents, { ...range, startedBy: 'any' });
    expect(any.runs.map((r) => [r.agentId, r.startedBy]).sort()).toEqual([['auto', 'autopilot'], ['hand', 'hand'], ['sched', 'schedule']]);
    expect(any.outcomes.merged).toBe(3);
  });

  it('leaves out reviewers and artifact agents even with any', () => {
    const ev = [...trail('rev', [['started', 0]]), ...trail('art', [['started', 0]])];
    const agents: LineAgent[] = [
      { ...agent('rev', { by: 'hand' }), spec: { reviewOf: 'auto' } },
      { ...agent('art', { by: 'hand' }), spec: { workIn: 'artifact-folder', artifactId: 'art-1' } },
    ];
    expect(lineRuns(ev, agents, { ...range, startedBy: 'any' }).runs).toEqual([]);
  });

  it('filters by project', () => {
    const ev = [...trail('x1', loops), ...trail('x2', loops, { projectId: 'p2' })];
    const agents = [agent('x1'), agent('x2', { projectId: 'p2' })];
    expect(lineRuns(ev, agents, { ...range, projectId: 'p2' }).runs.map((r) => r.agentId)).toEqual(['x2']);
    expect(lineRuns(ev, agents, range).runs).toHaveLength(2);
  });

  it('keeps only runs with an event in the range', () => {
    const ev = [...trail('old', [['card_approved', 0], ['started', 1], ['merged', 5]]), ...trail('new', [['card_approved', 0], ['started', 1], ['merged', 50]])];
    expect(lineRuns(ev, [agent('old'), agent('new')], { ...range, from: at(10) }).runs.map((r) => r.agentId)).toEqual(['new']);
  });

  it('201 runs give the 200 newest and more', () => {
    const ev: FlowEvent[] = [];
    const agents: LineAgent[] = [];
    for (let i = 0; i < 201; i++) {
      const id = `n${String(i).padStart(3, '0')}`;
      ev.push(...trail(id, [['card_approved', i], ['started', i + 1], ['merged', i + 10]]));
      agents.push(agent(id));
    }
    const out = lineRuns(ev, agents, range);
    expect(out.runs).toHaveLength(200);
    expect(out.more).toBe(true);
    expect(out.runs[0]!.agentId).toBe('n200');
    expect(out.runs.at(-1)!.agentId).toBe('n001');
    // The totals still count every run of the range.
    expect(out.outcomes.merged).toBe(201);
    expect(out.nodes.shipped?.runs).toBe(201);
    expect(() => AutopilotRuns.parse(out)).not.toThrow();
  });
});

describe('why cards waited on Dispatch', () => {
  const recorded = (r: LineRun) => Object.values(r.dispatch ?? {}).reduce((a, b) => a + b, 0);

  it('a run blocked for 2 hours and paused for 1 hour shows both, adding up to its Dispatch time', () => {
    const out = lineRuns(trail('d', [['card_approved', 0], ['started', 180], ['merged', 200]], { dispatch: { blocked: 120 * M, paused: 60 * M } }), [agent('d')], range);
    const r = out.runs[0]!;
    expect(r.dispatch).toEqual({ blocked: 120 * M, paused: 60 * M });
    expect(recorded(r)).toBe(r.msByNode.dispatch);
    expect(out.dispatch).toEqual({ ms: { blocked: 120 * M, paused: 60 * M }, runs: { blocked: 1, paused: 1 }, groupRuns: { blocked: 1, held: 1 }, unrecordedMs: 0, unrecordedRuns: 0 });
    expect(AutopilotRuns.parse(out)).toEqual(out);
  });

  it('a wait for a running slot after the start counts as no_slot', () => {
    const r = lineRuns(trail('d', [['card_approved', 0], ['slot_wait', 30, 20], ['started', 30], ['merged', 60]], { dispatch: { no_slot: 4 * M, blocked: 6 * M } }), [agent('d')], range).runs[0]!;
    expect(r.dispatch).toEqual({ blocked: 6 * M, no_slot: 24 * M });
    expect(recorded(r)).toBe(r.msByNode.dispatch);
  });

  it('a run without recorded reasons is all unrecorded; so is the gap of one with some', () => {
    const ev = [...trail('old', [['card_approved', 0], ['started', 45], ['merged', 60]]), ...trail('gap', [['card_approved', 0], ['started', 11], ['merged', 60]], { dispatch: { closed: 10 * M } })];
    const out = lineRuns(ev, [agent('old'), agent('gap')], range);
    const old = out.runs.find((r) => r.agentId === 'old')!;
    expect(old.dispatch).toBeUndefined();
    expect(dispatchUnrecordedMs(old)).toBe(45 * M);
    expect(out.dispatch).toEqual({ ms: { closed: 10 * M }, runs: { closed: 1 }, groupRuns: { held: 1 }, unrecordedMs: 46 * M, unrecordedRuns: 2 });
  });

  it('reasons that exceed the Dispatch time are cut to it', () => {
    const out = lineRuns(trail('d', [['card_approved', 0], ['started', 60], ['merged', 90]], { dispatch: { blocked: 60 * M, paused: 30 * M, off: 30 * M } }), [agent('d')], range);
    expect(out.runs[0]!.dispatch).toEqual({ blocked: 30 * M, paused: 15 * M, off: 15 * M });
    expect(out.runs[0]!.msByNode.dispatch).toBe(60 * M);
    expect(out.dispatch!.unrecordedMs).toBe(0);
  });

  it('a run held for two reasons counts once in its group; no Dispatch time gives no totals', () => {
    const out = lineRuns(trail('d', [['card_approved', 0], ['started', 60], ['merged', 90]], { dispatch: { paused: 30 * M, closed: 30 * M } }), [agent('d')], range);
    expect(out.dispatch).toMatchObject({ runs: { paused: 1, closed: 1 }, groupRuns: { held: 1 } });
    expect(lineRuns(trail('h', [['started', 0], ['merged', 9]]), [agent('h')], range).dispatch).toBeUndefined();
  });

  it('the totals cover every run of the range, also past the 200 listed', () => {
    const ev: FlowEvent[] = [];
    const agents: LineAgent[] = [];
    for (let i = 0; i < 205; i++) {
      ev.push(...trail(`n${i}`, [['card_approved', i], ['started', i + 3], ['merged', i + 10]], { dispatch: { blocked: 2 * M } }));
      agents.push(agent(`n${i}`));
    }
    const out = lineRuns(ev, agents, range);
    expect(out.runs).toHaveLength(200);
    expect(out.dispatch).toEqual({ ms: { blocked: 410 * M }, runs: { blocked: 205 }, groupRuns: { blocked: 205 }, unrecordedMs: 205 * M, unrecordedRuns: 205 });
  });
});

describe('lineRuns over a { from, to } window', () => {
  it('counts each run on the side of a change it began on, with every event of its trail', () => {
    const events = [
      // Began before the change at minute 100 and merged after it: before only, with its whole lead time.
      ...trail('a', [['card_approved', 10], ['started', 12], ['submitted', 80], ['gate_verified', 110, 0], ['merged', 120]]),
      // Began after it.
      ...trail('b', [['card_approved', 100], ['started', 101], ['submitted', 130], ['gate_verified', 140, 0], ['merged', 150]]),
      // Began before the window.
      ...trail('c', [['card_approved', 0], ['started', 1], ['merged', 9]]),
    ];
    const agents = [agent('a'), agent('b'), agent('c')];
    const before = lineRuns(events, agents, { from: at(5), to: at(100), now: at(200), match: 'began' });
    const after = lineRuns(events, agents, { from: at(100), to: at(195), now: at(200), match: 'began' });
    expect(before.runs.map((r) => r.agentId)).toEqual(['a']);
    expect(before.runs[0]!.leadMs).toBe(110 * M);
    expect(after.runs.map((r) => r.agentId)).toEqual(['b']);
    expect([before.from, before.to, after.from, after.to]).toEqual([at(5), at(100), at(100), at(195)]);
    // A range (events in it) would count run a on both sides.
    expect(lineRuns(events, agents, { from: at(100), to: at(195), now: at(200) }).runs.map((r) => r.agentId).sort()).toEqual(['a', 'b']);
  });
});

describe('autopilotRuns (store)', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  it("uses an archived agent's title and the card title from spec.autopilot", () => {
    const db = openStore(':memory:');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oide-line-runs-')));
    dirs.push(dir);
    const project = db.projects.open(dir, { name: 'repo' });
    const now = Date.now();
    const spec = {
      projectId: project.id,
      title: 'Spawned title',
      goal: 'Fix it',
      strategy: { kind: 'single' as const, lead: { model: 'opus' } },
      provider: 'codex' as const,
      autopilot: { boardId: 'b1', cardId: 'c1', cardTitle: 'Retry flaky e2e tests on CI' },
    };
    db.agents.insert({ id: 'agt-1', projectId: project.id, title: 'Retry flaky e2e tests', spec, status: 'done' });
    db.agents.update('agt-1', { archivedAt: now - 1_000, archiveReason: 'merged' });
    const add = (kind: FlowEventKind, ago: number, extra: Partial<FlowEvent> = {}) => db.flow.add({ agentId: 'agt-1', projectId: project.id, kind, at: now - ago * M, ...extra });
    add('card_approved', 60, { boardId: 'b1', cardId: 'c1' });
    add('started', 50);
    add('submitted', 30);
    add('gate_verified', 20, { value: 0 });
    add('merged', 10);

    const out = autopilotRuns(db, { range: '7d' }, now);
    expect(out.runs).toHaveLength(1);
    expect(out.runs[0]).toMatchObject({ agentId: 'agt-1', title: 'Retry flaky e2e tests', cardTitle: 'Retry flaky e2e tests on CI', provider: 'codex', outcome: 'merged', boardId: 'b1', cardId: 'c1', leadMs: 50 * M });
    expect(autopilotRuns(db, { range: '7d', projectId: 'other-project' }, now).runs).toEqual([]);
    // A { from, to } window: the run began 60 minutes ago; `to` is cut at now.
    expect(autopilotRuns(db, { from: now - 90 * M, to: now + 10 * M }, now)).toMatchObject({ from: now - 90 * M, to: now, runs: [{ agentId: 'agt-1' }] });
    expect(autopilotRuns(db, { from: now - 50 * M, to: now }, now).runs).toEqual([]);
  });
});
