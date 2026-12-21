/**
 * Pure layout and edge routing for the Autopilot screen (wiki screen-autopilot.md). The blocks are HTML laid out by
 * CSS grid (`LINE_LAYOUT`); the edges are one SVG overlay whose paths come from the blocks' measured boxes
 * (`routeEdges`). No DOM here, so the routing is tested without a layout engine.
 */
import { LINE_NODES, type LineGraphEdge, type LineGraphNode, type LineNode } from '@oide/protocol';
import type { IconName } from '@oide/ui';
import type { SettingsAnchor } from '../../stores/router';

/** Where each stage sits: the main column top to bottom, Needs you and Closed beside it. The gate's stages share one row (its group box). */
export const LINE_LAYOUT: Record<LineNode, { row: number; col: 'main' | 'side' }> = {
  approved: { row: 1, col: 'main' },
  dispatch: { row: 2, col: 'main' },
  setup: { row: 3, col: 'main' },
  build: { row: 4, col: 'main' },
  checks: { row: 5, col: 'main' },
  review: { row: 5, col: 'main' },
  needs_you: { row: 5, col: 'side' },
  verified: { row: 6, col: 'main' },
  landing: { row: 7, col: 'main' },
  shipped: { row: 8, col: 'main' },
  closed: { row: 8, col: 'side' },
};

/** The grid row of the Gate group box (Checks, then Review). */
export const GATE_ROW = 5;

export const LINE_ICONS: Record<LineNode, IconName> = {
  approved: 'board',
  dispatch: 'play',
  setup: 'folder',
  build: 'terminal',
  checks: 'clipboard',
  review: 'eye',
  needs_you: 'bell',
  verified: 'check',
  landing: 'branch',
  shipped: 'source-control',
  closed: 'archive',
};

/** What each stage does, for the inspector (one or two sentences). */
export const LINE_DESCRIPTIONS: Record<LineNode, string> = {
  approved: 'A person approved a card on a board that has Autopilot on. Nothing starts before that approval.',
  dispatch: 'Autopilot starts the card when a slot is free, within your plan usage, the daily cap and the review limit.',
  setup: 'oIDE makes the agent its own worktree on a new branch and runs the project’s setup.',
  build: 'A builder agent works on the card in its worktree until it submits the work for review.',
  checks: 'oIDE runs the project’s checks on the merged branch. Failures go back to the builder; what it cannot fix goes to you.',
  review: 'A reviewer agent on another CLI reads the change against the card’s acceptance criteria and sends findings back to the builder.',
  needs_you: 'The gate hands the work to you when it fails too many rounds, touches paths that need a person, or runs over budget. Your answer goes back to the builder.',
  verified: 'The work passed the gate. It waits here for its turn to land.',
  landing: 'The branch lands the way the project says: you merge it, oIDE opens a pull request, or oIDE merges it into main. Conflicts go back to the builder.',
  shipped: 'The change is on main and the card moves to Done.',
  closed: 'The work ends without a merge: you discarded it, or archived the agent.',
};

/** The Settings block that shapes each stage (Open in Settings). `withProject`: the project's own block, when the scope has one. */
export interface SettingsTarget {
  section: string;
  anchor: SettingsAnchor;
  withProject?: boolean;
}

export const LINE_SETTINGS: Partial<Record<LineNode, SettingsTarget>> = {
  dispatch: { section: 'agents', anchor: 'autopilot' },
  build: { section: 'agents', anchor: 'autopilot' },
  checks: { section: 'agents', anchor: 'verify' },
  review: { section: 'agents', anchor: 'verify' },
  needs_you: { section: 'perms', anchor: 'human-paths', withProject: true },
  verified: { section: 'agents', anchor: 'verify' },
  // Landing's Settings part edits the parts that are not per project (Settings › Agents › Landing); the project's
  // own landing has its button beside it.
  landing: { section: 'agents', anchor: 'agent-landing' },
  shipped: { section: 'projects', anchor: 'landing', withProject: true },
};

/** The Settings block of the send-back edges (Send back at most). */
export const SEND_BACK_SETTINGS: SettingsTarget = { section: 'agents', anchor: 'verify' };

/** The edges the inspector can select: the gate's send-backs. */
export const isSelectableEdge = (e: LineGraphEdge): boolean => e.kind === 'send_back';

/** The stages in flow order: the order of the buttons and of the arrow keys. */
export function flowOrder(nodes: readonly LineGraphNode[]): LineGraphNode[] {
  return [...nodes].sort((a, b) => LINE_NODES.indexOf(a.id) - LINE_NODES.indexOf(b.id));
}

/** The node an arrow key, Home or End moves to from `current`; undefined for other keys. */
export function stepNode(order: readonly LineNode[], current: LineNode, key: string): LineNode | undefined {
  const i = order.indexOf(current);
  if (i < 0) return undefined;
  switch (key) {
    case 'ArrowDown':
    case 'ArrowRight':
      return order[Math.min(order.length - 1, i + 1)];
    case 'ArrowUp':
    case 'ArrowLeft':
      return order[Math.max(0, i - 1)];
    case 'Home':
      return order[0];
    case 'End':
      return order[order.length - 1];
    default:
      return undefined;
  }
}

const TITLE_OF = (nodes: readonly LineGraphNode[], id: LineNode) => nodes.find((n) => n.id === id)?.title ?? id;

/** One sentence per edge, for the screen-reader list ("Checks sends work back to Build, at most 3 rounds"). */
export function edgeSentence(edge: LineGraphEdge, nodes: readonly LineGraphNode[]): string {
  const from = TITLE_OF(nodes, edge.from);
  const to = TITLE_OF(nodes, edge.to);
  const verb = { flow: 'goes on to', send_back: 'sends work back to', hand_over: 'hands work over to', feedback: 'answers', retry: 'sends work back to', close: 'ends in' }[edge.kind];
  return `${from} ${verb} ${to}${edge.label ? `, ${edge.label.charAt(0).toLowerCase()}${edge.label.slice(1)}` : ''}`;
}

/** A block's box relative to the graph's own top-left corner, in px. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RoutedEdge {
  edge: LineGraphEdge;
  /** SVG path data. */
  d: string;
  /** Loop-backs: where the edge's label sits (drawn rotated, reading up along the lane). */
  label?: { x: number; y: number; text: string };
}

/** Space between a block and the first lane on the left, and between lanes. */
export const LANE_GAP = 22;
/** How far right of the main column an edge that goes around an off stage runs. */
export const BYPASS_GAP = 20;
/** How far left of the side column the hand-over edges turn down. */
export const SIDE_TURN = 28;

/** The edges that go back up to the builder. */
export const LOOP_BACK: ReadonlySet<LineGraphEdge['kind']> = new Set(['send_back', 'feedback', 'retry']);

type Side = 'top' | 'bottom' | 'left' | 'right';
type Route = { kind: 'down' | 'bypass' | 'across' | 'back-left' | 'back-right'; out: Side; in: Side };

const cx = (b: Box) => b.x + b.w / 2;
const cy = (b: Box) => b.y + b.h / 2;
const r = (n: number) => Math.round(n * 10) / 10;

/** Which way an edge runs, from the stages' places and the boxes in between. */
function routeOf(edge: LineGraphEdge, boxes: Partial<Record<LineNode, Box>>): Route {
  const a = LINE_LAYOUT[edge.from];
  const b = LINE_LAYOUT[edge.to];
  const from = boxes[edge.from]!;
  const to = boxes[edge.to]!;
  if (LOOP_BACK.has(edge.kind)) return a.col === 'side' ? { kind: 'back-right', out: 'top', in: 'right' } : { kind: 'back-left', out: 'left', in: 'left' };
  if (a.col !== b.col) return { kind: 'across', out: 'right', in: 'left' };
  const between = (Object.keys(boxes) as LineNode[]).some((id) => {
    if (id === edge.from || id === edge.to || LINE_LAYOUT[id].col !== a.col) return false;
    const box = boxes[id]!;
    return box.y >= from.y + from.h - 1 && box.y + box.h <= to.y + 1;
  });
  return between ? { kind: 'bypass', out: 'right', in: 'right' } : { kind: 'down', out: 'bottom', in: 'top' };
}

/**
 * Paths for the edges, from the blocks' boxes. Forward edges in a column run bottom to top; one that would cross an
 * off stage goes around it on the right; hand-overs and closes turn across to the side column; loop-backs from the
 * main column run up a lane on the left (one lane per target and kind, the longest outermost) and the one from the
 * side column runs up beside it. Where several edges leave or enter one side of a block they are spread along it.
 */
export function routeEdges(edges: readonly LineGraphEdge[], boxes: Partial<Record<LineNode, Box>>): RoutedEdge[] {
  const drawn = edges.filter((e) => boxes[e.from] && boxes[e.to]);
  const routes = new Map(drawn.map((e) => [e.id, routeOf(e, boxes)]));

  // Lanes on the left, one per (target, kind): shorter spans inside, so no lane crosses another's entry.
  const backs = drawn.filter((e) => routes.get(e.id)!.kind === 'back-left');
  const laneKeys = [...new Set(backs.map((e) => `${e.to}:${e.kind}`))];
  const span = (key: string) => Math.max(...backs.filter((e) => `${e.to}:${e.kind}` === key).map((e) => cy(boxes[e.from]!)));
  laneKeys.sort((p, q) => span(p) - span(q));
  const main = (Object.keys(boxes) as LineNode[]).filter((id) => LINE_LAYOUT[id].col === 'main').map((id) => boxes[id]!);
  const left = Math.min(...main.map((b) => b.x));
  const mainRight = Math.max(...main.map((b) => b.x + b.w));
  const laneX = (e: LineGraphEdge) => left - LANE_GAP * (laneKeys.indexOf(`${e.to}:${e.kind}`) + 1);

  // Ports: the edges on one side of a block, spread along it in the order that keeps them from crossing.
  const ports = new Map<string, { id: string; key: number }[]>();
  const addPort = (node: LineNode, side: Side, id: string, key: number) => {
    const k = `${node}:${side}`;
    ports.set(k, [...(ports.get(k) ?? []), { id, key }]);
  };
  for (const e of drawn) {
    const route = routes.get(e.id)!;
    const from = boxes[e.from]!;
    const to = boxes[e.to]!;
    // Leaving: the nearer target first (higher on the side). Entering a lane's target: the outer lane higher.
    addPort(e.from, route.out, e.id, route.out === 'left' ? -laneX(e) : cy(to));
    addPort(e.to, route.in, e.id, route.kind === 'back-left' ? laneX(e) : route.in === 'right' && route.kind === 'back-right' ? cx(from) : cy(from));
  }
  const portAt = (node: LineNode, side: Side, id: string): { x: number; y: number } => {
    const box = boxes[node]!;
    const list = ports.get(`${node}:${side}`)!;
    // Lanes that share a target and kind share one entry point.
    const keys = [...new Set(list.map((p) => p.key))].sort((p, q) => p - q);
    const i = keys.indexOf(list.find((p) => p.id === id)!.key);
    const t = (i + 1) / (keys.length + 1);
    switch (side) {
      case 'top':
        return { x: box.x + box.w * t, y: box.y };
      case 'bottom':
        return { x: box.x + box.w * t, y: box.y + box.h };
      case 'left':
        return { x: box.x, y: box.y + box.h * t };
      case 'right':
        return { x: box.x + box.w, y: box.y + box.h * t };
    }
  };

  const labelled = new Set<string>();
  return drawn.map((e) => {
    const route = routes.get(e.id)!;
    const s = portAt(e.from, route.out, e.id);
    const t = portAt(e.to, route.in, e.id);
    switch (route.kind) {
      case 'down': {
        if (Math.abs(s.x - t.x) < 0.5) return { edge: e, d: `M${r(s.x)} ${r(s.y)}V${r(t.y)}` };
        const midY = (s.y + t.y) / 2;
        return { edge: e, d: `M${r(s.x)} ${r(s.y)}V${r(midY)}H${r(t.x)}V${r(t.y)}` };
      }
      case 'bypass': {
        const x = mainRight + BYPASS_GAP;
        return { edge: e, d: `M${r(s.x)} ${r(s.y)}H${r(x)}V${r(t.y)}H${r(t.x)}` };
      }
      case 'across': {
        const x = boxes[e.to]!.x - SIDE_TURN;
        return { edge: e, d: `M${r(s.x)} ${r(s.y)}H${r(x)}V${r(t.y)}H${r(t.x)}` };
      }
      case 'back-right':
        return { edge: e, d: `M${r(s.x)} ${r(s.y)}V${r(t.y)}H${r(t.x)}` };
      case 'back-left': {
        const x = laneX(e);
        const lane = `${e.to}:${e.kind}`;
        const first = !labelled.has(lane);
        labelled.add(lane);
        // One label per lane, beside its vertical run, halfway up the longest edge in it.
        const label = first && e.label ? { x: r(x - 5), y: r((t.y + span(lane)) / 2), text: e.label } : undefined;
        return { edge: e, d: `M${r(s.x)} ${r(s.y)}H${r(x)}V${r(t.y)}H${r(t.x)}`, ...(label ? { label } : {}) };
      }
    }
  });
}

/** The room the left lanes need, so the grid leaves it free. */
export function laneRoom(edges: readonly LineGraphEdge[]): number {
  const lanes = new Set(edges.filter((e) => LOOP_BACK.has(e.kind) && LINE_LAYOUT[e.from].col === 'main').map((e) => `${e.to}:${e.kind}`));
  return LANE_GAP * (lanes.size + 1) + 14;
}
