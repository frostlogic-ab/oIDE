import { describe, expect, it } from 'vitest';
import { TELEMETRY_EVENTS, type FlowLanding } from '@oide/protocol';
import { openStore, type FlowEvent } from '@oide/store';
import { buildBoardFlow, buildUsageFlow, flowNumbers, trails } from './usage-flow';
import { boardFlow, rangeStart, usageStats } from './usage-stats';

const H = 3_600_000;
const DAY = 24 * H;

/** Events of one agent: `[kind, hoursAfter base, value?]`. */
function trail(agentId: string, projectId: string, base: number, steps: Array<[FlowEvent['kind'], number, number?]>, card?: { boardId: string; cardId: string }): FlowEvent[] {
  return steps.map(([kind, h, value]) => ({
    agentId,
    projectId,
    kind,
    at: base + h * H,
    ...(value !== undefined ? { value } : {}),
    ...(card && (kind === 'card_started' || kind === 'card_approved') ? card : {}),
  }));
}

/** UTC as local time (offset 0), "now" at noon of day 100. */
const offsetMs = 0;
const now = 100 * DAY + 12 * H;
const projects = [
  { id: 'p1', name: 'alpha' },
  { id: 'p2', name: 'beta' },
];
function flow(events: FlowEvent[], range: '7d' | '30d' | '1y' = '7d') {
  const { sinceDay, today } = rangeStart(range, now, offsetMs);
  return buildUsageFlow({ events, sinceDay, today, offsetMs, now, projects });
}

describe('flow numbers', () => {
  it('one agent: spawned, submits, gets feedback, submits again, merged', () => {
    const base = now - 2 * DAY;
    const events = trail('a1', 'p1', base, [
      ['started', 0],
      ['submitted', 1],
      ['feedback_sent', 3], // waited 2 h
      ['submitted', 4],
      ['pr_opened', 4.5],
      ['merged', 6, 50_000], // waited 2 h
    ]);
    const f = flow(events)!;
    expect(f.shipped).toBe(1);
    expect(f.outcome).toEqual({ merged: 1, discarded: 0, closed: 0, open: 0 });
    expect(f.leadMs).toEqual({ median: 6 * H, p90: 6 * H, n: 1, fromApproval: 0 });
    expect(f.workingMs).toEqual({ median: 4 * H, p90: 4 * H, n: 1 });
    expect(f.waitingMs).toEqual({ median: 2 * H, p90: 2 * H, n: 2 });
    expect(f.tokensPerMerge).toEqual({ median: 50_000, n: 1 });
    // No gate ran: no yield, no rounds.
    expect(f.gated).toBe(0);
    expect(f.rounds).toEqual([0, 0, 0, 0]);
    expect(f.projects).toEqual([expect.objectContaining({ projectId: 'p1', name: 'alpha', shipped: 1 })]);
  });

  it('lead time runs from a person approving the card when there is one', () => {
    const base = now - 3 * DAY;
    const events = trail('a1', 'p1', base, [
      ['card_approved', 0],
      ['started', 10],
      ['card_started', 10],
      ['submitted', 12],
      ['merged', 15],
    ], { boardId: 'b1', cardId: 'c1' });
    const f = flow(events)!;
    expect(f.leadMs).toMatchObject({ median: 15 * H, fromApproval: 1 });
    expect(f.workingMs).toMatchObject({ median: 2 * H });
    expect(buildBoardFlow(events, 'b1', now - 30 * DAY, now)).toEqual({ shipped: 1, medianLeadMs: 15 * H, leadFrom: 'approval' });
    expect(buildBoardFlow(events, 'b2', now - 30 * DAY, now)).toEqual({ shipped: 0 });
  });

  it('budget hits: a card that went over in the range counts once, however often; a hit before the range does not count', () => {
    const since = now - 7 * DAY;
    const events = [
      // Two hits in the range (Continue in between): one card.
      ...trail('a1', 'p1', now - 3 * DAY, [['started', 0], ['budget_hit', 2, 0], ['budget_hit', 5, 1]]),
      // Its only hit is before the range.
      ...trail('a2', 'p1', now - 10 * DAY, [['started', 0], ['budget_hit', 1, 0]]),
      // No hit.
      ...trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['submitted', 1]]),
    ];
    const n = flowNumbers(trails(events), since, now);
    expect(n.budgetHits).toBe(1);
    // None in the range: absent, not 0.
    expect(flowNumbers(trails(trail('a2', 'p1', now - 10 * DAY, [['started', 0], ['budget_hit', 1, 0]])), since, now).budgetHits).toBeUndefined();
    // A scope with only a hit still has flow to show.
    expect(flow(trail('a4', 'p1', now - DAY, [['budget_hit', 1, 1]]))?.budgetHits).toBe(1);
  });

  it('first-pass yield and fix rounds follow the gate ends', () => {
    const base = now - DAY;
    const events = [
      // Verified with no send-back.
      ...trail('a1', 'p1', base, [['started', 0], ['submitted', 1], ['gate_verified', 1.2, 0]]),
      // Two send-backs, then Verified.
      ...trail('a2', 'p1', base, [['started', 0], ['submitted', 1], ['submitted', 2], ['submitted', 3], ['gate_verified', 3.1, 2]]),
      // Handed over after 3 send-backs.
      ...trail('a3', 'p2', base, [['started', 0], ['submitted', 1], ['gate_failed', 5, 3]]),
      // One send-back, then Verified; then the user sends feedback and it is Verified first time again.
      ...trail('a4', 'p2', base, [['started', 0], ['submitted', 1], ['gate_verified', 2, 1], ['feedback_sent', 4], ['submitted', 5], ['gate_verified', 5.5, 0]]),
    ];
    const f = flow(events)!;
    expect(f.gated).toBe(5);
    expect(f.firstPass).toBe(2);
    expect(f.rounds).toEqual([2, 1, 1, 1]);
    // Waiting starts at the gate's end, not at the submit before it.
    expect(f.waitingMs).toEqual({ median: 2 * H, p90: 2 * H, n: 1 });
    expect(f.outcome).toEqual({ merged: 0, discarded: 0, closed: 0, open: 4 });
    expect(f.leadMs).toBeUndefined();
    expect(f.shipped).toBe(0);
    expect(f.projects.map((p) => [p.name, p.gated, p.firstPass])).toEqual([
      ['beta', 3, 1],
      ['alpha', 2, 1],
    ]);
  });

  it('median and 90th percentile over several merges; discarded and open agents count in the outcome', () => {
    const base = now - 5 * DAY;
    const events = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].flatMap((h, i) => trail(`m${i}`, 'p1', base, [['started', 0], ['submitted', h / 2], ['merged', h, h * 1000]])),
      ...trail('d1', 'p1', base, [['started', 0], ['discarded', 2]]),
      ...trail('o1', 'p2', base, [['started', 0], ['submitted', 2]]),
    ];
    const f = flow(events)!;
    expect(f.shipped).toBe(10);
    expect(f.leadMs).toMatchObject({ median: 5 * H, p90: 9 * H, n: 10 });
    expect(f.tokensPerMerge).toEqual({ median: 5000, n: 10 });
    expect(f.outcome).toEqual({ merged: 10, discarded: 1, closed: 0, open: 1 });
  });

  it('a merge in the range counts its start from before the range; an agent started before it is not in the outcome', () => {
    const events = trail('a1', 'p1', now - 20 * DAY, [['started', 0], ['submitted', 24], ['merged', 19 * 24]]);
    const f = flow(events)!;
    expect(f.shipped).toBe(1);
    expect(f.leadMs?.median).toBe(19 * DAY);
    expect(f.outcome).toEqual({ merged: 0, discarded: 0, closed: 0, open: 0 });
  });

  it('an empty range has no flow at all, and a merge without a start has no lead time', () => {
    expect(flow([])).toBeUndefined();
    expect(flow(trail('a1', 'p1', now - 40 * DAY, [['started', 0], ['merged', 2]]))).toBeUndefined();
    // Recorded before flow events existed: only the merge.
    const f = flow(trail('a1', 'p1', now - DAY, [['merged', 0, 900]]))!;
    expect(f.shipped).toBe(1);
    expect(f.leadMs).toBeUndefined();
    expect(f.workingMs).toBeUndefined();
    expect(f.waitingMs).toBeUndefined();
    expect(f.tokensPerMerge).toEqual({ median: 900, n: 1 });
  });

  it('needs-person and round-0 hand-overs count as gated but never as first pass; rounds hold every gate end', () => {
    const base = now - DAY;
    const events = [
      ...trail('a1', 'p1', base, [['started', 0], ['submitted', 1], ['gate_verified', 1.5, 0]]),
      ...trail('a2', 'p1', base, [['started', 0], ['submitted', 1], ['gate_needs_person', 1.5, 0]]),
      ...trail('a3', 'p1', base, [['started', 0], ['submitted', 1], ['gate_failed', 1.5, 0]]),
    ];
    const f = flow(events)!;
    expect(f.gated).toBe(3);
    expect(f.firstPass).toBe(1);
    expect(f.rounds).toEqual([3, 0, 0, 0]);
  });

  it('archived without a merge (done, or by hand) is closed, not open', () => {
    const base = now - DAY;
    const f = flow([
      ...trail('a1', 'p1', base, [['started', 0], ['archived', 3]]),
      ...trail('a2', 'p1', base, [['started', 0], ['submitted', 1], ['archived', 3]]),
      ...trail('a3', 'p1', base, [['started', 0]]),
    ])!;
    expect(f.outcome).toEqual({ merged: 0, discarded: 0, closed: 2, open: 1 });
    // Archiving ends no wait for a person.
    expect(f.waitingMs).toBeUndefined();
  });

  it('unarchived and merged again: the first merge counts', () => {
    const f = flow(trail('a1', 'p1', now - DAY, [['started', 0], ['submitted', 1], ['merged', 2, 100], ['submitted', 5], ['merged', 6, 300]]))!;
    expect(f.shipped).toBe(1);
    expect(f.leadMs?.median).toBe(2 * H);
    expect(f.workingMs?.median).toBe(1 * H);
    expect(f.tokensPerMerge?.median).toBe(100);
  });

  it('the board line says where its lead time runs from when merges differ', () => {
    const card = { boardId: 'b1', cardId: 'c1' };
    const events = [
      ...trail('a1', 'p1', now - DAY, [['card_approved', 0], ['started', 1], ['card_started', 1], ['merged', 4]], card),
      ...trail('a2', 'p1', now - DAY, [['started', 0], ['card_started', 0], ['merged', 2]], card),
    ];
    expect(buildBoardFlow(events, 'b1', now - 30 * DAY, now)).toEqual({ shipped: 2, medianLeadMs: 2 * H, leadFrom: 'mixed' });
    expect(buildBoardFlow(events.filter((e) => e.agentId === 'a2'), 'b1', now - 30 * DAY, now)).toEqual({ shipped: 1, medianLeadMs: 2 * H, leadFrom: 'start' });
  });

  it('a removed project folds into one row', () => {
    const f = flow(trail('a1', 'gone', now - DAY, [['started', 0], ['merged', 2]]))!;
    expect(f.projects).toEqual([expect.objectContaining({ name: 'Removed or unknown project', shipped: 1 })]);
    expect(f.projects[0]!.projectId).toBeUndefined();
  });

  it('weeks start on Monday (the first one on the range’s first day) and carry each week’s merges and yield', () => {
    // Day 100 (1970-04-11) is a Saturday; 30 days back starts on day 71 (a Friday).
    const f = flow(
      [
        ...trail('a1', 'p1', 95 * DAY, [['started', 0], ['submitted', 1], ['gate_verified', 1, 0], ['merged', 4]]), // Mon 6 Apr
        ...trail('a2', 'p1', 96 * DAY, [['started', 0], ['submitted', 1], ['gate_failed', 2, 3]]),
        ...trail('a3', 'p1', 80 * DAY, [['started', 0], ['merged', 10]]),
      ],
      '30d',
    )!;
    expect(f.weeks[0]!.start).toBe('1970-03-13');
    expect(f.weeks.slice(1).every((w) => new Date(`${w.start}T00:00:00Z`).getUTCDay() === 1)).toBe(true);
    expect(f.weeks.at(-1)).toMatchObject({ start: '1970-04-06', merged: 1, leadMs: 4 * H, gated: 2, firstPass: 1 });
    const mid = f.weeks.find((w) => w.start === '1970-03-16')!;
    expect(mid).toMatchObject({ merged: 1, leadMs: 10 * H, gated: 0 });
    expect(f.weeks.filter((w) => w.leadMs === undefined).every((w) => w.merged === 0)).toBe(true);
    expect(f.weeks.reduce((n, w) => n + w.merged, 0)).toBe(f.shipped);
  });

  it('trails group per agent, whatever the input order', () => {
    const t = trails([
      { agentId: 'a', projectId: 'p1', kind: 'merged', at: 5 },
      { agentId: 'b', projectId: 'p1', kind: 'started', at: 1 },
      { agentId: 'a', projectId: 'p1', kind: 'started', at: 1 },
    ]);
    expect(t.map((x) => [x.agentId, x.startedAt, x.mergedAt])).toEqual([
      ['a', 1, 5],
      ['b', 1, undefined],
    ]);
    expect(flowNumbers(t, 0, 10).leadMs?.median).toBe(4);
  });
});

describe('Verified → merged through the landing queue', () => {
  const MIN = 60_000;
  /** An agent merged `daysAgo`; `landing` only when the queue merged it. */
  const merged = (agentId: string, projectId: string, daysAgo: number, landing?: FlowLanding): FlowEvent[] => [
    { agentId, projectId, kind: 'started', at: now - daysAgo * DAY - H },
    { agentId, projectId, kind: 'merged', at: now - daysAgo * DAY, ...(landing ? { landing } : {}) },
  ];
  const checked = (min: number): FlowLanding => ({ ms: { checking: min * MIN }, holds: {}, checkRuns: 1 });

  it('median and p90 per project over the range, and where the time went', () => {
    const events = [
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((m) => merged(`a${m}`, 'p1', 1, checked(m))),
      ...merged('a10', 'p1', 2, { ms: { waiting: 20 * MIN, holding: 30 * MIN, checking: 10 * MIN }, holds: { main_dirty: 25 * MIN, paused: 5 * MIN }, checkRuns: 2 }),
      // Before the range.
      ...merged('old', 'p1', 20, checked(600)),
      // Merged by hand or through a pull request: in the project's merges, not in its landings.
      ...merged('hand', 'p1', 1),
      ...merged('b1', 'p2', 1, checked(40)),
    ];
    const f = flow(events)!;
    const row = (name: string) => f.projects.find((p) => p.name === name)!;
    expect(row('alpha').shipped).toBe(11);
    expect(row('alpha').landings).toEqual({
      totalMs: { median: 5 * MIN, p90: 9 * MIN, n: 10 },
      ms: { waiting: 20 * MIN, holding: 30 * MIN, checking: 55 * MIN },
      holds: { main_dirty: 25 * MIN, paused: 5 * MIN },
      checkRuns: 11,
    });
    expect(row('beta').landings).toMatchObject({ totalMs: { median: 40 * MIN, p90: 40 * MIN, n: 1 } });
    expect(flow(events, '30d')!.projects.find((p) => p.name === 'alpha')!.landings!.totalMs).toEqual({ median: 6 * MIN, p90: 60 * MIN, n: 11 });
  });

  it('nothing without queue landings', () => {
    const f = flow([...merged('hand', 'p1', 1), ...merged('old', 'p1', 20, checked(5))])!;
    expect(f.projects).toHaveLength(1);
    expect(f.projects[0]).not.toHaveProperty('landings');
  });
});

describe('usage.stats and usage.boardFlow read flow_events', () => {
  const spec = (projectId: string) => ({ projectId, title: 'Fix it', goal: 'Make it green', strategy: { kind: 'single' as const, lead: { model: 'opus' } } });

  it('adds a flow part only when the range has flow, and the board line counts the board’s merges', () => {
    const at = new Date(2026, 10, 27, 15).getTime();
    const s = openStore(':memory:');
    const p = s.projects.open('/code/a', { name: 'alpha' });
    expect(usageStats(s, '7d', at).flow).toBeUndefined();
    s.agents.insert({ id: 'a1', projectId: p.id, spec: spec(p.id), status: 'ready-for-review' });
    const add = (kind: FlowEvent['kind'], hAgo: number, extra: Partial<FlowEvent> = {}) => s.flow.add({ agentId: 'a1', projectId: p.id, kind, at: at - hAgo * H, ...extra });
    add('card_approved', 30, { boardId: 'b1', cardId: 'c1' });
    add('started', 26);
    add('card_started', 26, { boardId: 'b1', cardId: 'c1' });
    add('submitted', 25);
    add('merged', 20, { value: 1234 });
    const st = usageStats(s, '7d', at);
    expect(st.flow).toMatchObject({ shipped: 1, leadMs: { median: 10 * H, fromApproval: 1 }, tokensPerMerge: { median: 1234, n: 1 } });
    expect(st.flow!.projects).toEqual([expect.objectContaining({ projectId: p.id, name: 'alpha' })]);
    expect(boardFlow(s, 'b1', at)).toEqual({ shipped: 1, medianLeadMs: 10 * H, leadFrom: 'approval' });
    expect(boardFlow(s, 'other', at)).toEqual({ shipped: 0 });
    // A merge 40 days ago is outside the board's 30 days.
    expect(boardFlow(s, 'b1', at + 40 * DAY)).toEqual({ shipped: 0 });
  });
});

describe('rounds not caused by the branch in the flow', () => {
  it('counts not_branch rounds per week, overall and per project; none means no field', () => {
    const events = [
      ...trail('a1', 'p1', now - 20 * DAY, [['started', 0], ['submitted', 1], ['not_branch', 1.1, 1]]),
      ...trail('a2', 'p1', now - 2 * DAY, [['started', 0], ['submitted', 1], ['not_branch', 1.1, 1], ['not_branch', 1.2, 1], ['gate_verified', 1.3, 0]]),
      ...trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['submitted', 1], ['gate_verified', 1.2, 0]]),
    ];
    const f = flow(events, '30d')!;
    expect(f.notBranch).toBe(3);
    expect(f.weeks.filter((w) => w.notBranch).map((w) => w.notBranch)).toEqual([1, 2]);
    expect(f.projects.map((p) => [p.name, p.notBranch])).toEqual([
      ['alpha', 3],
      ['beta', undefined],
    ]);
    expect(flow(events, '7d')!.notBranch).toBe(2);
    expect(flow(trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['gate_verified', 1, 0]]))!.notBranch).toBeUndefined();
  });
});

describe('agent setup time in the flow', () => {
  it('per week: how many setups ran, their median and their sum; a week without one has no field', () => {
    const MIN = 60_000;
    const events = [
      ...trail('a1', 'p1', now - 20 * DAY, [['started', 0], ['setup', 0.1, 4 * MIN]]),
      ...trail('a2', 'p1', now - 2 * DAY, [['started', 0], ['setup', 0.1, 6 * MIN]]),
      ...trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['setup', 0.1, 10 * MIN]]),
      ...trail('a4', 'p2', now - 2 * DAY, [['started', 0], ['setup', 0.1, 2 * MIN]]),
    ];
    const f = flow(events, '30d')!;
    const withSetup = f.weeks.filter((w) => w.setup);
    expect(withSetup.map((w) => w.setup)).toEqual([
      { n: 1, medianMs: 4 * MIN, totalMs: 4 * MIN },
      { n: 3, medianMs: 6 * MIN, totalMs: 18 * MIN },
    ]);
    expect(f.weeks.filter((w) => !w.setup).every((w) => !('setup' in w))).toBe(true);
  });
});

describe('flaky checks in the flow', () => {
  it('counts flaky checks per week, overall and per project', () => {
    const events = [
      ...trail('a1', 'p1', now - 20 * DAY, [['started', 0], ['submitted', 1], ['checks_flaky', 1.1, 1], ['gate_verified', 1.2, 0]]),
      ...trail('a2', 'p1', now - 2 * DAY, [['started', 0], ['submitted', 1], ['checks_flaky', 1.1, 2], ['gate_verified', 1.2, 0]]),
      ...trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['submitted', 1], ['gate_verified', 1.2, 0]]),
    ];
    const f = flow(events, '30d')!;
    expect(f.flaky).toBe(3);
    const weeks = f.weeks.filter((w) => w.flaky);
    expect(weeks.map((w) => w.flaky)).toEqual([1, 2]);
    expect(f.projects.map((p) => [p.name, p.flaky])).toEqual([
      ['alpha', 3],
      ['beta', undefined],
    ]);
    // Out of a 7-day range: only the recent one.
    expect(flow(events, '7d')!.flaky).toBe(2);
    // No flaky checks: no field at all.
    expect(flow(trail('a3', 'p2', now - 2 * DAY, [['started', 0], ['gate_verified', 1, 0]]))!.flaky).toBeUndefined();
  });

  it('the store takes checks_flaky after the flow_events rebuild, keeping older rows', () => {
    const at = new Date(2026, 10, 27, 15).getTime();
    const s = openStore(':memory:');
    const p = s.projects.open('/code/a', { name: 'alpha' });
    s.agents.insert({ id: 'a1', projectId: p.id, spec: { projectId: p.id, title: 'Fix it', goal: 'Make it green', strategy: { kind: 'single' as const, lead: { model: 'opus' } } }, status: 'ready-for-review' });
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'started', at: at - 3 * H });
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'checks_flaky', at: at - H, value: 2 })).toBe(true);
    expect(s.flow.forAgent('a1').map((e) => [e.kind, e.value])).toEqual([
      ['started', undefined],
      ['checks_flaky', 2],
    ]);
    expect(usageStats(s, '7d', at).flow?.flaky).toBe(2);
  });
});

describe('flow numbers by oIDE version and by checks list', () => {
  /** A gate end with what produced it. */
  const gate = (agentId: string, at: number, kind: 'gate_verified' | 'gate_failed', rounds: number, oideVersion?: string, checksList?: string): FlowEvent => ({
    agentId,
    projectId: 'p1',
    kind,
    at,
    value: rounds,
    ...(oideVersion ? { oideVersion } : {}),
    ...(checksList ? { checksList } : {}),
  });
  const base = now - 2 * DAY;
  const events: FlowEvent[] = [
    // Before oIDE recorded the version: one first-pass gate.
    ...trail('a0', 'p1', base, [['started', 0]]),
    gate('a0', base + 1 * H, 'gate_verified', 0),
    // 0.41.0 on list aaaaaa: one first pass, one handed over.
    ...trail('a1', 'p1', base, [['started', 0], ['merged', 5]]),
    gate('a1', base + 2 * H, 'gate_verified', 0, '0.41.0', 'aaaaaaaaaaaa'),
    ...trail('a2', 'p1', base, [['started', 0]]),
    gate('a2', base + 3 * H, 'gate_failed', 3, '0.41.0', 'aaaaaaaaaaaa'),
    // 0.42.1 on list bbbbbb: two first passes; a1's later gate too.
    ...trail('a3', 'p1', base, [['started', 0]]),
    gate('a3', base + 4 * H, 'gate_verified', 0, '0.42.1', 'bbbbbbbbbbbb'),
    gate('a1', base + 4.5 * H, 'gate_verified', 1, '0.42.1', 'bbbbbbbbbbbb'),
    ...trail('a4', 'p1', base, [['started', 0]]),
    gate('a4', base + 5 * H, 'gate_verified', 0, '0.42.10', 'bbbbbbbbbbbb'),
  ];

  it('splits gate ends by the oIDE version that ran them, newest first, and by checks list', () => {
    const f = flow(events)!;
    expect(f.gated).toBe(6);
    expect(f.versions).toEqual([
      { version: '0.42.10', gated: 1, firstPass: 1 },
      { version: '0.42.1', gated: 2, firstPass: 1 },
      { version: '0.41.0', gated: 2, firstPass: 1 },
      { gated: 1, firstPass: 1 },
    ]);
    expect(f.checksLists).toEqual([
      { list: 'bbbbbbbbbbbb', gated: 3, firstPass: 2 },
      { list: 'aaaaaaaaaaaa', gated: 2, firstPass: 1 },
      { gated: 1, firstPass: 1 },
    ]);
    expect(f.oideVersion).toBeUndefined();
  });

  it('filtered by an oIDE version: only its gate ends, and only the agents it gated', () => {
    const { sinceDay, today } = rangeStart('7d', now, offsetMs);
    const f = buildUsageFlow({ events, sinceDay, today, offsetMs, now, projects, oideVersion: '0.41.0' })!;
    expect(f.oideVersion).toBe('0.41.0');
    expect(f.gated).toBe(2);
    expect(f.firstPass).toBe(1);
    expect(f.rounds).toEqual([1, 0, 0, 1]);
    // a1 and a2 only; a1's merge is that version's work.
    expect(f.outcome).toEqual({ merged: 1, discarded: 0, closed: 0, open: 1 });
    expect(f.checksLists).toEqual([{ list: 'aaaaaaaaaaaa', gated: 2, firstPass: 1 }]);
    // Every version stays on offer.
    expect(f.versions?.map((v) => v.version)).toEqual(['0.42.10', '0.42.1', '0.41.0', undefined]);
  });

  it('a version with no gate ends in the range still answers, with zeros', () => {
    const { sinceDay, today } = rangeStart('7d', now, offsetMs);
    const f = buildUsageFlow({ events, sinceDay, today, offsetMs, now, projects, oideVersion: '0.1.0' })!;
    expect(f).toMatchObject({ oideVersion: '0.1.0', gated: 0, shipped: 0, outcome: { merged: 0, discarded: 0, closed: 0, open: 0 } });
    expect(f.checksLists).toBeUndefined();
  });
});

describe('gate batches and submit → checks done in the flow', () => {
  const batch = (agentId: string, projectId: string, at: number, size: number, runs: number, outcome: NonNullable<FlowEvent['gateBatch']>['outcome']): FlowEvent => ({ agentId, projectId, kind: 'gate_batch', at, gateBatch: { size, runs, outcome } });

  it('per week and per project: check runs per submission and how many batches failed, of those that answered', () => {
    const events = [
      // Last week, p1: a batch of 4 that passed in one run, and one of 3 whose culprit cost 4 runs more.
      ...trail('a1', 'p1', now - 9 * DAY, [['started', 0], ['submitted', 1]]),
      batch('a1', 'p1', now - 9 * DAY + 2 * H, 4, 1, 'passed'),
      batch('a1', 'p1', now - 9 * DAY + 5 * H, 3, 5, 'culprit_found'),
      // This week, p1: main fails what failed (one run), and a stopped batch (its members are batched again).
      ...trail('a2', 'p1', now - 2 * DAY, [['started', 0], ['submitted', 1]]),
      batch('a2', 'p1', now - 2 * DAY + 2 * H, 2, 1, 'base_failing'),
      batch('a2', 'p1', now - 2 * DAY + 3 * H, 2, 1, 'cancelled'),
      // This week, p2: no answer, so each of 2 ran alone too.
      ...trail('a3', 'p2', now - 1 * DAY, [['started', 0], ['submitted', 1]]),
      batch('a3', 'p2', now - 1 * DAY + 2 * H, 2, 3, 'fell_back'),
    ];
    const f = flow(events, '30d')!;
    expect(f.gateBatches).toEqual({ batches: 5, submissions: 11, runs: 11, answered: 3, failed: 2 });
    const weeks = f.weeks.filter((w) => w.gateBatches);
    expect(weeks.map((w) => w.gateBatches)).toEqual([
      { batches: 2, submissions: 7, runs: 6, answered: 2, failed: 1 },
      { batches: 3, submissions: 4, runs: 5, answered: 1, failed: 1 },
    ]);
    expect(f.weeks.filter((w) => !w.gateBatches).every((w) => !('gateBatches' in w))).toBe(true);
    expect(f.projects.map((p) => [p.name, p.gateBatches])).toEqual([
      ['alpha', { batches: 4, submissions: 9, runs: 8, answered: 3, failed: 2 }],
      ['beta', { batches: 1, submissions: 2, runs: 3, answered: 0, failed: 0 }],
    ]);
    // Out of a 7-day range: only this week's.
    expect(flow(events, '7d')!.gateBatches).toEqual({ batches: 3, submissions: 4, runs: 5, answered: 1, failed: 1 });
  });

  it('submit → checks done: from each submit to the gate checks run that answered it, overall and per project', () => {
    const events = [
      ...trail('a1', 'p1', now - 2 * DAY, [['started', 0], ['submitted', 1], ['checks_done', 1.5], ['gate_failed', 2, 1], ['submitted', 4], ['checks_done', 5], ['gate_verified', 5.5, 1]]),
      // A checks run with no submit before it (a rerun after the answer) is no submit's wait.
      ...trail('a2', 'p2', now - 2 * DAY, [['started', 0], ['submitted', 1], ['checks_done', 3], ['checks_done', 4], ['gate_verified', 4.5, 0]]),
    ];
    const f = flow(events)!;
    expect(f.checkedMs).toEqual({ median: H, p90: 2 * H, n: 3 });
    expect(f.projects.map((p) => [p.name, p.checkedMs?.median])).toEqual([
      ['alpha', 0.5 * H],
      ['beta', 2 * H],
    ]);
    expect(flow(trail('a3', 'p1', now - DAY, [['started', 0], ['submitted', 1]]))!.checkedMs).toBeUndefined();
  });

  it('the store keeps a gate batch on its first member and reads it back', () => {
    const at = new Date(2026, 11, 10, 15).getTime();
    const s = openStore(':memory:');
    const p = s.projects.open('/code/a', { name: 'alpha' });
    s.agents.insert({ id: 'a1', projectId: p.id, spec: { projectId: p.id, title: 'Fix it', goal: 'Make it green', strategy: { kind: 'single' as const, lead: { model: 'opus' } } }, status: 'ready-for-review' });
    s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'submitted', at: at - 3 * H });
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'checks_done', at: at - 2 * H })).toBe(true);
    expect(s.flow.add({ agentId: 'a1', projectId: p.id, kind: 'gate_batch', at: at - H, gateBatch: { size: 3, runs: 1, outcome: 'passed' } })).toBe(true);
    expect(s.flow.forAgent('a1').map((e) => [e.kind, e.gateBatch])).toEqual([
      ['submitted', undefined],
      ['checks_done', undefined],
      ['gate_batch', { size: 3, runs: 1, outcome: 'passed' }],
    ]);
    const stats = usageStats(s, '7d', at).flow!;
    expect(stats.gateBatches).toEqual({ batches: 1, submissions: 3, runs: 1, answered: 1, failed: 0 });
    expect(stats.checkedMs).toEqual({ median: H, p90: H, n: 1 });
  });
});

describe('waits for a running slot, for a review and for a person’s answer in the flow', () => {
  it('per project and overall: how many, their median and their sum, of the waits that ended in the range', () => {
    const S = 1_000;
    const events = [
      ...trail('a1', 'p1', now - 2 * DAY, [['started', 0], ['slot_wait', 0, 90 * S], ['asked', 1, 120 * S], ['asked', 2, 30 * S], ['review_done', 3, 300 * S], ['slot_wait', 4, 30 * S], ['asked', 5, 60 * S]]),
      ...trail('a2', 'p2', now - 2 * DAY, [['started', 0], ['slot_wait', 0, 10 * S], ['review_done', 3, 100 * S]]),
      // Before the range: not counted.
      ...trail('a3', 'p1', now - 30 * DAY, [['started', 0], ['slot_wait', 0, 999 * S]]),
    ];
    const f = flow(events)!;
    expect(f.slotWaitMs).toEqual({ n: 3, medianMs: 30 * S, totalMs: 130 * S });
    expect(f.reviewMs).toEqual({ n: 2, medianMs: 100 * S, totalMs: 400 * S });
    expect(f.askedMs).toEqual({ n: 3, medianMs: 60 * S, totalMs: 210 * S });
    const by = Object.fromEntries(f.projects.map((p) => [p.name, [p.slotWaitMs, p.reviewMs, p.askedMs]]));
    expect(by).toEqual({
      alpha: [
        { n: 2, medianMs: 30 * S, totalMs: 120 * S },
        { n: 1, medianMs: 300 * S, totalMs: 300 * S },
        { n: 3, medianMs: 60 * S, totalMs: 210 * S },
      ],
      beta: [{ n: 1, medianMs: 10 * S, totalMs: 10 * S }, { n: 1, medianMs: 100 * S, totalMs: 100 * S }, undefined],
    });
    // None in the range: no field.
    const none = flow(trail('a4', 'p1', now - DAY, [['started', 0], ['submitted', 1]]))!;
    expect([none.slotWaitMs, none.reviewMs, none.askedMs]).toEqual([undefined, undefined, undefined]);
  });

  it('usage.stats reads them from flow_events, and no telemetry event carries them', () => {
    const at = new Date(2026, 11, 14, 15).getTime();
    const s = openStore(':memory:');
    const p = s.projects.open('/code/a', { name: 'alpha' });
    s.agents.insert({ id: 'a1', projectId: p.id, spec: { projectId: p.id, title: 'Fix it', goal: 'Make it green', strategy: { kind: 'single' as const, lead: { model: 'opus' } } }, status: 'ready-for-review' });
    const add = (kind: FlowEvent['kind'], hAgo: number, value?: number) => s.flow.add({ agentId: 'a1', projectId: p.id, kind, at: at - hAgo * H, ...(value !== undefined ? { value } : {}) });
    add('started', 5);
    add('slot_wait', 5, 90_000);
    add('asked', 4, 120_000);
    add('review_done', 2, 240_000);
    const stats = usageStats(s, '7d', at).flow!;
    expect(stats.projects).toEqual([expect.objectContaining({ projectId: p.id, slotWaitMs: { n: 1, medianMs: 90_000, totalMs: 90_000 }, reviewMs: { n: 1, medianMs: 240_000, totalMs: 240_000 }, askedMs: { n: 1, medianMs: 120_000, totalMs: 120_000 } })]);
    // Local only: no event in the telemetry catalogue has a property for them.
    const props = Object.values(TELEMETRY_EVENTS).flatMap((e) => Object.keys((e as { props: { shape: object } }).props.shape));
    expect(props.length).toBeGreaterThan(0);
    for (const name of ['slot_wait', 'slotWaitMs', 'review_done', 'reviewMs', 'askedMs', 'stages', 'leadMeanMs', 'meanMs']) expect(props).not.toContain(name);
    for (const kind of ['slot_wait', 'review_done', 'asked']) expect(Object.keys(TELEMETRY_EVENTS)).not.toContain(kind);
  });
});

describe('where a merged card’s time went, stage by stage', () => {
  /** Approved, set up, started, asked, waited for a slot, checked and reviewed, needed a person, checked again, Verified, landed. */
  const full = (agentId: string, projectId: string, base: number) =>
    trail(agentId, projectId, base, [
      ['card_approved', 0],
      ['setup', 1, 0.5 * H], // 0.5 → 1
      ['started', 1],
      ['asked', 2, 0.5 * H], // 1.5 → 2
      ['slot_wait', 3, 0.25 * H], // 2.75 → 3
      ['submitted', 4],
      ['checks_done', 4.5], // 4 → 4.5
      ['review_done', 5, 0.5 * H], // 4.5 → 5
      ['gate_needs_person', 5, 0],
      ['feedback_sent', 6], // waiting for you 5 → 6
      ['submitted', 7],
      ['checks_done', 7.25], // 7 → 7.25
      ['review_done', 7.5, 0.25 * H], // 7.25 → 7.5
      ['gate_verified', 7.5, 1],
      ['merged', 9], // landing 7.5 → 9
    ]);

  it('the mean per merged card in each stage, adding up to the mean lead time', () => {
    const events = [
      ...full('a1', 'p1', now - 2 * DAY),
      // Merged before the newer events existed: all of it is working time.
      ...trail('a2', 'p1', now - 3 * DAY, [['started', 0], ['submitted', 2], ['merged', 4]]),
    ];
    const s = flow(events)!.projects.find((p) => p.name === 'alpha')!.stages!;
    expect(s.n).toBe(2);
    expect(s.leadMeanMs).toBe(6.5 * H);
    expect(s.meanMs).toEqual({
      before_start: 0.25 * H, // 0 → 1 less the setup
      setup: 0.25 * H,
      slot_wait: 0.125 * H,
      working: 3.625 * H, // (3.25 h + 4 h) / 2
      checks: 0.375 * H,
      review: 0.375 * H,
      waiting_for_you: 0.75 * H, // (0.5 h asked + 1 h after the gate) / 2
      landing: 0.75 * H,
    });
    const sum = Object.values(s.meanMs).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(s.leadMeanMs);
  });

  it('an old merge is all working, never a negative part; a stage nobody was in is absent', () => {
    const f = flow(trail('a1', 'p1', now - DAY, [['started', 0], ['merged', 3]]))!;
    expect(f.projects[0]!.stages).toEqual({ n: 1, leadMeanMs: 3 * H, meanMs: { working: 3 * H } });
    // A merge without a start or an approval has no lead time: no stages, and no error.
    expect(flow(trail('a2', 'p1', now - DAY, [['merged', 3]]))!.projects[0]).not.toHaveProperty('stages');
  });

  it('an instant two stages share counts once, and spans are cut to the lead time', () => {
    const events = trail('a1', 'p1', now - DAY, [
      ['started', 0],
      ['setup', 0, 2 * H], // before the start, without a card: outside the lead time
      ['review_done', 3, 2 * H], // 1 → 3
      ['slot_wait', 2, 0.5 * H], // the reviewer's wait for a slot, inside the review: 1.5 → 2
      ['gate_verified', 3, 0],
      ['asked', 4, 0.5 * H], // after Verified: part of the landing
      ['merged', 5],
    ]);
    const s = flow(events)!.projects[0]!.stages!;
    expect(s.meanMs).toEqual({ working: 1 * H, slot_wait: 0.5 * H, review: 1.5 * H, landing: 2 * H });
    expect(Object.values(s.meanMs).every((ms) => ms > 0)).toBe(true);
    expect(Object.values(s.meanMs).reduce((a, b) => a + b, 0)).toBe(s.leadMeanMs);
  });

  it('only merges in the range count; a project without one has no stages, and a range without merges no row', () => {
    const events = [...full('a1', 'p1', now - 30 * DAY), ...trail('a2', 'p2', now - DAY, [['started', 0], ['submitted', 1]])];
    const f = flow(events)!;
    expect(f.projects.find((p) => p.name === 'beta')).not.toHaveProperty('stages');
    expect(f.projects.find((p) => p.name === 'alpha')).toBeUndefined();
    expect(flow(events, '1y')!.projects.find((p) => p.name === 'alpha')!.stages!.n).toBe(1);
  });

  it('a gate end that needed a person waits until the feedback or the merge, whatever came between', () => {
    const events = trail('a1', 'p1', now - DAY, [
      ['started', 0],
      ['gate_failed', 1, 3], // handed over: waits for you 1 → 2
      ['feedback_sent', 2],
      ['gate_needs_person', 3, 0], // waits for you 3 → 6
      ['submitted', 4], // the person answered in the terminal: still their wait until the merge
      ['gate_needs_person', 5, 0], // already waiting: not a second wait
      ['merged', 6],
    ]);
    expect(flow(events)!.projects[0]!.stages!.meanMs).toEqual({ working: 2 * H, waiting_for_you: 4 * H });
    // A Verified after it: the landing holds its own part, the rest is the person's.
    const verified = trail('a2', 'p1', now - DAY, [['started', 0], ['gate_needs_person', 1, 0], ['submitted', 2], ['gate_verified', 3, 0], ['merged', 4]]);
    expect(flow(verified)!.projects[0]!.stages!.meanMs).toEqual({ working: 1 * H, waiting_for_you: 2 * H, landing: 1 * H });
  });
});
