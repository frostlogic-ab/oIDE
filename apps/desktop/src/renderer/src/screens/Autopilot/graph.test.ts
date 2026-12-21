import { describe, expect, it } from 'vitest';
import { AutopilotRuns, LINE_NODES, Settings, lineGraph, type LineNode } from '@oide/protocol';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { BYPASS_GAP, LANE_GAP, SIDE_TURN, edgeSentence, flowOrder, laneRoom, routeEdges, stepNode, type Box } from './graph';
import { UNRECORDED_EDGE, edgesWithRuns, edgesWithTrace, filterRuns, lineStats, roundsText, runTrace, tookText } from './runs';

const withReviewer = (on: boolean) => {
  const s = structuredClone(fxSettings);
  s.agents.verification.reviewer = on;
  return Settings.parse(s);
};

/** A plausible layout: the main column at x 100–360, the side column at 456; rows 60 high, 36 apart, the gate taller. */
const W = 260;
const box = (x: number, y: number, w = W, h = 60): Box => ({ x, y, w, h });
const BOXES: Record<LineNode, Box> = {
  approved: box(100, 0),
  dispatch: box(100, 96),
  setup: box(100, 192),
  build: box(100, 288),
  checks: box(112, 412, W - 24),
  review: box(112, 508, W - 24),
  needs_you: box(456, 460, 200),
  verified: box(100, 616),
  landing: box(100, 712),
  shipped: box(100, 808),
  closed: box(456, 808, 200),
};

describe('Autopilot graph helpers', () => {
  it('orders the stages along the flow, whatever order they come in', () => {
    const g = lineGraph(withReviewer(true));
    expect(flowOrder([...g.nodes].reverse()).map((n) => n.id)).toEqual([...LINE_NODES]);
    expect(flowOrder(g.nodes).map((n) => n.id)).toEqual(['approved', 'dispatch', 'setup', 'build', 'checks', 'review', 'needs_you', 'verified', 'landing', 'shipped', 'closed']);
  });

  it('moves along the flow with the arrow keys, Home and End', () => {
    const order = [...LINE_NODES];
    expect(stepNode(order, 'build', 'ArrowDown')).toBe('checks');
    expect(stepNode(order, 'build', 'ArrowUp')).toBe('setup');
    expect(stepNode(order, 'approved', 'ArrowUp')).toBe('approved');
    expect(stepNode(order, 'checks', 'End')).toBe('closed');
    expect(stepNode(order, 'checks', 'Home')).toBe('approved');
    expect(stepNode(order, 'checks', 'Enter')).toBeUndefined();
  });

  it('draws a forward edge straight down from one block to the next', () => {
    const g = lineGraph(withReviewer(true));
    const routed = routeEdges(g.edges, BOXES);
    // Approved → Dispatch: bottom centre to top centre.
    expect(routed.find((r) => r.edge.id === 'approved-dispatch')!.d).toBe('M230 60V96');
    // Build → Checks enters the gate's first stage at its centre too.
    expect(routed.find((r) => r.edge.id === 'build-checks')!.d).toBe('M230 348V412');
  });

  it('loops each send-back edge up its own lane on the left with its label', () => {
    const g = lineGraph(withReviewer(true));
    const routed = routeEdges(g.edges, BOXES);
    const back = routed.find((r) => r.edge.id === 'checks-build')!;
    // Three lanes on the left, shortest inside: Checks' send-back, Review's, then the landing retry outermost.
    const lane = (i: number) => 100 - LANE_GAP * i;
    // Out of Checks' left side, along its lane, into Build's left side (below the outer lanes' entries).
    expect(back.d).toBe(`M112 442H${lane(1)}V333H100`);
    expect(back.label).toEqual({ x: lane(1) - 5, y: (333 + 442) / 2, text: 'at most 3 rounds', rotate: true });
    const review = routed.find((r) => r.edge.id === 'review-build')!;
    expect(review.d).toBe(`M112 538H${lane(2)}V318H100`);
    expect(review.label?.text).toBe('at most 3 rounds');
    const retry = routed.find((r) => r.edge.id === 'landing-build')!;
    expect(retry.d).toBe(`M100 742H${lane(3)}V303H100`);
    expect(retry.label?.text).toBe('Conflicts or a failed re-check');
    expect(laneRoom(g.edges)).toBe(LANE_GAP * 4 + 14);
  });

  it('puts past runs’ counts on the edges, and the unrecorded rounds on a lane of their own', () => {
    const g = lineGraph(withReviewer(true));
    const runs = AutopilotRuns.parse({
      from: 0,
      to: 1,
      nodes: {},
      edges: [
        { id: 'build-checks', n: 3 },
        { id: 'checks-build', n: 2 },
      ],
      outcomes: { merged: 1, discarded: 0, archived: 0, open: 0 },
      runs: [],
      more: false,
    });
    const stats = lineStats(runs);
    stats.edges[UNRECORDED_EDGE] = 4;
    const edges = edgesWithRuns(g, stats);
    const routed = routeEdges(edges, BOXES);
    const at = (id: string) => routed.find((r) => r.edge.id === id)!;
    expect(at('checks-build').label?.text).toBe('Sent back · 2');
    // A flow edge's count sits to the right of its vertical run.
    expect(at('build-checks').label).toEqual({ x: 236, y: (348 + 412) / 2 + 4, text: '3 runs', anchor: 'start' });
    // Not taken: no count; a loop keeps its settings label.
    expect(at('approved-dispatch').label).toBeUndefined();
    expect(at('review-build').label?.text).toBe('at most 3 rounds');
    expect(at(UNRECORDED_EDGE).label?.text).toBe('Sent back (step not recorded) · 4');
    // Below Checks' own send-back on its left side, out to the next lane, so the two never cross.
    expect(at(UNRECORDED_EDGE).d.startsWith(`M112 452H${100 - 2 * LANE_GAP}V`)).toBe(true);
    expect(at('checks-build').d.startsWith(`M112 432H${100 - LANE_GAP}V`)).toBe(true);
    expect(laneRoom(edges)).toBe(LANE_GAP * 5 + 14);
    expect(edgeSentence(edges.find((e) => e.id === UNRECORDED_EDGE)!, g.nodes)).toBe('The gate sends work back to Build, step not recorded');
  });

  it('goes around an off stage and turns across to the side column', () => {
    const g = lineGraph(withReviewer(false));
    const routed = routeEdges(g.edges, BOXES);
    // Review is off: Checks → Verified runs right of the main column, not through Review.
    const bypass = routed.find((r) => r.edge.id === 'checks-verified')!;
    expect(bypass.d).toBe(`M348 452H${360 + BYPASS_GAP}V646H360`);
    // Checks hands over to Needs you above the bypass, turning down before the side column.
    expect(routed.find((r) => r.edge.id === 'checks-needs_you')!.d).toBe(`M348 432H${456 - SIDE_TURN}V490H456`);
    // Needs you answers Build up its own side.
    expect(routed.find((r) => r.edge.id === 'needs_you-build')!.d).toBe('M556 460V318H360');
  });

  it('draws nothing for a block not measured yet', () => {
    expect(routeEdges(lineGraph(withReviewer(true)).edges, {})).toEqual([]);
  });

  it('names every edge in a sentence', () => {
    const g = lineGraph(withReviewer(true));
    const say = (id: string) => edgeSentence(g.edges.find((e) => e.id === id)!, g.nodes);
    expect(say('checks-build')).toBe('Checks sends work back to Build, at most 3 rounds');
    expect(say('approved-dispatch')).toBe('Approved goes on to Dispatch');
    expect(say('needs_you-build')).toBe('Needs you answers Build');
    expect(say('landing-build')).toBe('Landing sends work back to Build, conflicts or a failed re-check');
  });
});

describe('one run traced through the line', () => {
  const sentBack = { checks: 1, review: 0, conflicts: 1, unknown: 2 };
  const run = {
    msByNode: { build: 1 },
    sentBack,
    steps: [
      { node: 'build' as const, kind: 'flow' as const, at: 0 },
      { node: 'checks' as const, kind: 'flow' as const, at: 1 },
      { node: 'build' as const, kind: 'send_back' as const, at: 2 },
      { node: 'checks' as const, kind: 'flow' as const, at: 3 },
      { node: 'build' as const, kind: 'send_back' as const, at: 4 },
    ],
  };

  it('counts each edge the steps took, and the unrecorded rounds on their own lane', () => {
    const t = runTrace(run);
    expect([...t.nodes].sort()).toEqual(['build', 'checks']);
    expect(Object.fromEntries(t.edges)).toEqual({ 'build-checks': 2, 'checks-build': 2, [UNRECORDED_EDGE]: 2 });
  });

  it('marks the edges taken, "×2" on a loop taken twice, and strips every other count and label', () => {
    const graph = lineGraph(withReviewer(false));
    const out = edgesWithTrace(edgesWithRuns(graph, undefined), runTrace(run));
    const by = (id: string) => out.find((e) => e.id === id)!;
    expect(by('checks-build')).toMatchObject({ traced: 2, count: '×2' });
    expect(by('checks-build').label).toBeUndefined();
    expect(by(UNRECORDED_EDGE)).toMatchObject({ traced: 2, count: '×2', from: 'checks', to: 'build' });
    expect(by('landing-build').traced).toBeUndefined();
    expect(by('landing-build').label).toBeUndefined();
  });

  it('says its send-backs by step, filters by stage and edge, and names an edge filter', () => {
    expect(roundsText({ rounds: 4, sentBack })).toBe('4 send-backs: checks 1, conflicts 1, not recorded 2');
    expect(roundsText({ rounds: 0, sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 } })).toBe('No send-backs');
    const runs = [{ ...run, agentId: 'a', projectId: 'p', title: 'One', provider: 'claude' as const, startedBy: 'hand' as const, outcome: 'open' as const, rounds: 4 }];
    expect(filterRuns(runs, { through: 'checks' })).toHaveLength(1);
    expect(filterRuns(runs, { through: 'review' })).toHaveLength(0);
    expect(filterRuns(runs, { took: 'checks-build', query: 'on' })).toHaveLength(1);
    expect(filterRuns(runs, { took: 'review-build' })).toHaveLength(0);
    const title = (n: LineNode) => n;
    expect(tookText('review-build', title)).toBe('Sent back by the review');
    expect(tookText('checks-needs_you', title)).toBe('Handed to you by the checks');
    expect(tookText(UNRECORDED_EDGE, title)).toBe('Sent back (step not recorded)');
  });
});
