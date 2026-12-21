import { describe, expect, it } from 'vitest';
import { LINE_NODES, Settings, lineGraph, type LineNode } from '@oide/protocol';
import { settings as fxSettings } from '../../lib/mock/fixtures';
import { BYPASS_GAP, LANE_GAP, SIDE_TURN, edgeSentence, flowOrder, laneRoom, routeEdges, stepNode, type Box } from './graph';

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

  it('loops a send-back edge up a lane on the left with its label', () => {
    const g = lineGraph(withReviewer(true));
    const routed = routeEdges(g.edges, BOXES);
    const back = routed.find((r) => r.edge.id === 'checks-build')!;
    // Two lanes on the left: send-backs inside (shorter), the landing retry outside.
    const lane = 100 - LANE_GAP;
    // Out of Checks' left side, along the lane, into Build's left side (below the retry's entry).
    expect(back.d).toBe(`M112 442H${lane}V328H100`);
    expect(routed.find((r) => r.edge.id === 'review-build')!.d).toBe(`M112 538H${lane}V328H100`);
    expect(back.label).toEqual({ x: lane - 5, y: (328 + 538) / 2, text: 'at most 3 rounds' });
    // The second send-back shares the lane, and the label is drawn once.
    expect(routed.find((r) => r.edge.id === 'review-build')!.label).toBeUndefined();
    const retry = routed.find((r) => r.edge.id === 'landing-build')!;
    expect(retry.d).toBe(`M100 742H${100 - 2 * LANE_GAP}V308H100`);
    expect(retry.label?.text).toBe('Conflicts or a failed re-check');
    expect(laneRoom(g.edges)).toBe(LANE_GAP * 3 + 14);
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
