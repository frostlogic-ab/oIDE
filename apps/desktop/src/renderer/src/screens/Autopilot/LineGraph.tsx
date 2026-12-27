import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { LineGraph as Graph, LineGraphNode, LineNode } from '@oide/protocol';
import { Icon, Tooltip, cn } from '@oide/ui';
import { GATE_ROW, LINE_ICONS, LINE_LAYOUT, LOOP_BACK, edgeSentence, flowOrder, isSelectableEdge, laneRoom, routeEdges, stepNode, type Box } from './graph';
import { nodeStatText, timeFill, type DrawnEdge, type LineStats, type LiveMarker } from './runs';

/** Space between the main column and the side column: room for the edges that go around an off stage and turn across. */
const SIDE_GAP = 96;
/** Space between rows: room for an arrow. */
const ROW_GAP = 36;

/** Live markers drawn on a stage at most; the rest are counted ("+3"). */
const MAX_MARKERS = 5;

/** What a node says to a screen reader: its title, who runs it, its chips, whether it is off, and its past runs. */
export function nodeLabel(n: LineGraphNode, stat?: string, changed?: boolean): string {
  return [n.title, `run by ${n.runBy}`, ...n.chips, ...(n.off ? ['off'] : []), ...(stat ? [stat] : []), ...(changed ? ['shaped by the compared change'] : [])].join(', ');
}

/** Whose turn it is on a stage, how it did and what shapes it: a block's text, on the drawing and in the phone's column (`wrap`: nothing is cut). */
export function StageText({ node: n, stat, selected, markersWidth, wrap = false }: { node: LineGraphNode; stat?: string | undefined; selected: boolean; markersWidth?: number | undefined; wrap?: boolean }) {
  const cut = wrap ? undefined : 'truncate';
  return (
    <>
      <span className="flex items-center gap-2 min-w-0" style={markersWidth ? { paddingRight: markersWidth } : undefined}>
        <Icon name={LINE_ICONS[n.id]} size={15} className={n.off ? 'text-ink-4' : selected ? 'text-accent' : 'text-ink-3'} />
        <span className={cn('font-semibold text-[13px]', cut, n.off ? 'text-ink-3' : 'text-ink')}>{n.title}</span>
        {n.off && <span className="ml-auto shrink-0 text-[10.5px] font-semibold tracking-[0.06em] uppercase text-ink-3">Off</span>}
      </span>
      <span className={cn('text-[12px] text-ink-3', cut)}>{n.runBy}</span>
      {stat && (
        <span data-stat={n.id} className="text-[12px] text-ink-2 tabular-nums leading-normal">
          {stat}
        </span>
      )}
      {n.chips.length > 0 && (
        <span className="flex flex-wrap gap-1 mt-0.5">
          {n.chips.map((c) => (
            <span key={c} className={cn('px-1.5 py-px rounded-[6px] text-[11px]', wrap ? 'min-w-0' : 'whitespace-nowrap', n.off ? 'border border-line-2 text-ink-3' : 'bg-selected text-ink-2')}>
              {c}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/**
 * The line drawn top to bottom: one `<button>` per stage, in flow order, laid out by CSS grid (the gate's stages in a
 * group box), and one SVG overlay with the edges, routed from the buttons' measured boxes (ResizeObserver). Arrow keys
 * move along the flow; Enter or a click selects a stage. A list only screen readers see names every edge.
 *
 * With past runs (`stats`), each stage says how many runs reached it and their median time (Dispatch its 90th
 * percentile too; the text wraps, never cut), filled with the accent
 * as strongly as its share of the time; each edge carries its count, and edges no run took are thin. `live` puts a
 * marker for each agent at work on its stage; a click opens it. `trace` (a run selected in the Runs tab) highlights the
 * stages that run went through and the edges it took (`DrawnEdge.traced`, "×2" on a loop taken twice) and dims the rest.
 * A click on an edge's count (`onEdgeCount`) lists the runs that took it.
 */
export function LineGraph({
  graph,
  edges,
  selected,
  selectedEdge,
  onSelect,
  onSelectEdge,
  stats,
  live,
  onOpenAgent,
  trace,
  onEdgeCount,
  statText,
  outlined,
}: {
  graph: Graph;
  /** The edges to draw (the graph's, with past runs' counts); the graph's own when absent. */
  edges?: readonly DrawnEdge[];
  selected: LineNode | undefined;
  /** A selected send-back edge (its id). */
  selectedEdge?: string | undefined;
  onSelect: (node: LineNode) => void;
  /** Selects a send-back edge: a click or Enter on its line (the gate's loops back to Build). */
  onSelectEdge?: (edge: string) => void;
  stats?: LineStats | undefined;
  live?: Partial<Record<LineNode, LiveMarker[]>>;
  onOpenAgent?: (agentId: string) => void;
  /** The stages a selected run went through; with it, the edges' `traced` say which it took. */
  trace?: ReadonlySet<LineNode> | undefined;
  onEdgeCount?: (edgeId: string) => void;
  /** Before and after a change: what each stage says instead of its past runs ("median 14m → 9m"). */
  statText?: Partial<Record<LineNode, string>> | undefined;
  /** The stage the compared change shapes: outlined. */
  outlined?: LineNode | undefined;
}) {
  const drawnEdges: readonly DrawnEdge[] = edges ?? graph.edges;
  // A marker id from useId has characters url(#…) may not take.
  const uid = `line-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const canvas = useRef<HTMLDivElement | null>(null);
  const buttons = useRef(new Map<LineNode, HTMLButtonElement>());
  const [boxes, setBoxes] = useState<Partial<Record<LineNode, Box>>>({});
  const [size, setSize] = useState({ w: 0, h: 0 });

  const nodes = useMemo(() => flowOrder(graph.nodes), [graph.nodes]);
  const order = useMemo(() => nodes.map((n) => n.id), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const measure = useCallback(() => {
    const root = canvas.current;
    if (!root) return;
    const at = root.getBoundingClientRect();
    const next: Partial<Record<LineNode, Box>> = {};
    for (const [id, el] of buttons.current) {
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) next[id] = { x: b.left - at.left, y: b.top - at.top, w: b.width, h: b.height };
    }
    setSize({ w: root.scrollWidth, h: root.scrollHeight });
    setBoxes(next);
  }, []);

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === 'undefined' || !canvas.current) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(canvas.current);
    for (const el of buttons.current.values()) ro.observe(el);
    return () => ro.disconnect();
  }, [measure, graph]);

  const routed = useMemo(() => routeEdges(drawnEdges, boxes), [drawnEdges, boxes]);
  const maxShare = useMemo(() => Math.max(0, ...Object.values(stats?.nodes ?? {}).map((s) => s.share)), [stats]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, id: LineNode) => {
    const next = stepNode(order, id, e.key);
    if (!next) return;
    e.preventDefault();
    buttons.current.get(next)?.focus();
  };

  const block = (id: LineNode, place?: { row: number; col: number; side?: boolean }): ReactNode => {
    const n = byId.get(id);
    if (!n) return null;
    const isSelected = selected === id;
    const traced = trace?.has(id);
    const s = stats?.nodes[id];
    const stat = statText ? statText[id] : stats ? nodeStatText(id, s) : undefined;
    const changed = outlined === id;
    const fill = !isSelected && !n.off && s ? timeFill(s.share, maxShare) : undefined;
    const markers = live?.[id] ?? [];
    const shown = markers.slice(0, MAX_MARKERS);
    const more = markers.length - shown.length;
    return (
      <div
        key={id}
        className={cn('relative z-[2] min-w-0 transition-opacity', trace && !traced && 'opacity-40')}
        style={place ? { gridRow: place.row, gridColumn: place.col, alignSelf: place.side ? 'center' : undefined } : undefined}
      >
        <button
          type="button"
          ref={(el) => {
            if (el) buttons.current.set(id, el);
            else buttons.current.delete(id);
          }}
          data-node={id}
          aria-label={nodeLabel(n, stat, changed)}
          aria-current={isSelected ? 'true' : undefined}
          data-traced={trace ? String(Boolean(traced)) : undefined}
          data-changed={changed ? 'true' : undefined}
          onClick={() => onSelect(id)}
          onKeyDown={(e) => onKeyDown(e, id)}
          style={{ ...(fill ? { backgroundColor: fill } : {}), ...(changed ? { outline: '2px dashed var(--color-accent)', outlineOffset: 3 } : {}) }}
          className={cn(
            'relative w-full min-w-0 text-left flex flex-col gap-1 px-3 py-2.5 rounded-[10px] border cursor-pointer font-[inherit] box-border',
            n.off ? 'border-dashed bg-ground text-ink-3' : 'bg-card text-ink',
            isSelected ? 'border-accent bg-selected' : traced ? 'border-accent' : n.off ? 'border-line-3 hover:border-line-hover' : 'border-line-2 hover:border-line-3',
          )}
        >
          <StageText node={n} stat={stat} selected={isSelected} markersWidth={markers.length ? (shown.length + (more ? 1.6 : 0)) * 16 : undefined} />
        </button>
        {markers.length > 0 && (
          <ul aria-label={`Agents in ${n.title}`} data-markers={id} className="absolute top-2 right-2 m-0 p-0 list-none flex items-center gap-0">
            {shown.map((m) => (
              <li key={m.agentId} className="flex">
                <Tooltip content={`${m.title} · ${m.status}`} placement="top-end" portal>
                  <button
                    type="button"
                    aria-label={`${m.title}, ${m.status}`}
                    data-agent={m.agentId}
                    onClick={() => onOpenAgent?.(m.agentId)}
                    className="w-4 h-4 grid place-items-center rounded-full bg-transparent border-0 p-0 cursor-pointer hover:bg-selected focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <span aria-hidden="true" className="block w-2 h-2 rounded-full" style={{ background: m.color, boxShadow: '0 0 0 2px var(--color-card)' }} />
                  </button>
                </Tooltip>
              </li>
            ))}
            {more > 0 && (
              <li className="text-[11px] text-ink-3 pl-0.5 tabular-nums" aria-label={`${more} more`}>
                +{more}
              </li>
            )}
          </ul>
        )}
      </div>
    );
  };

  const main = (id: LineNode) => block(id, { row: LINE_LAYOUT[id].row, col: 2 });
  const side = (id: LineNode) => block(id, { row: LINE_LAYOUT[id].row, col: 4, side: true });
  const touches = (e: DrawnEdge) => (trace ? Boolean(e.traced) : e.id === selectedEdge || (selected !== undefined && (e.from === selected || e.to === selected)));
  const lane = laneRoom(drawnEdges);
  /** A count with past runs lists the runs that took the edge (not "×2" while a run is traced). */
  const clickable = (e: DrawnEdge) => Boolean(onEdgeCount && !trace && e.count && (e.n ?? 0) > 0);
  /** With past runs: taken edges a little heavier, edges no run took thin. */
  const width = (e: DrawnEdge) => (trace ? (e.traced ? 2.2 : 1) : (touches(e) ? 1.7 : 1.4) + (stats ? ((e.n ?? 0) > 0 ? 0.4 : -0.6) : 0));

  return (
    <div className="flex-1 min-h-0 overflow-auto">
      <div
        ref={canvas}
        data-testid="line-graph"
        className="relative isolate grid mx-auto box-border"
        style={{
          gridTemplateColumns: `${lane}px minmax(232px, 300px) ${SIDE_GAP}px minmax(176px, 228px)`,
          rowGap: ROW_GAP,
          padding: '20px 32px 40px 8px',
          width: 'max-content',
        }}
      >
        <svg className="absolute left-0 top-0 z-[1] pointer-events-none overflow-visible" width={size.w} height={size.h} aria-hidden="true" focusable="false">
          <defs>
            {(['ink-4', 'accent'] as const).map((c) => (
              <marker key={c} id={`${uid}-arrow-${c}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0L8 4L0 8z" fill={`var(--color-${c})`} />
              </marker>
            ))}
          </defs>
          {routed.map(({ edge, d }) => {
            const colour = touches(edge) ? 'accent' : 'ink-4';
            return (
              <path
                key={edge.id}
                data-edge={edge.id}
                data-traced={trace ? String(Boolean(edge.traced)) : undefined}
                d={d}
                fill="none"
                stroke={`var(--color-${colour})`}
                strokeWidth={width(edge)}
                strokeOpacity={trace ? (edge.traced ? undefined : 0.3) : stats && !edge.n ? 0.7 : undefined}
                strokeDasharray={LOOP_BACK.has(edge.kind) ? '5 4' : undefined}
                strokeLinejoin="round"
                markerEnd={`url(#${uid}-arrow-${colour})`}
              />
            );
          })}
          {routed.map(({ edge, label }) =>
            label ? (
              <text
                key={`${edge.id}-label`}
                data-edge-label={edge.id}
                x={label.x}
                y={label.y}
                transform={label.rotate ? `rotate(-90 ${label.x} ${label.y})` : undefined}
                textAnchor={label.anchor ?? 'middle'}
                fontSize={11}
                fill={edge.count ? 'var(--color-ink-2)' : 'var(--color-ink-3)'}
                stroke="var(--color-ground)"
                strokeWidth={3}
                paintOrder="stroke"
                style={{
                  fontVariantNumeric: 'tabular-nums',
                  ...(clickable(edge) ? { pointerEvents: 'auto', cursor: 'pointer' } : {}),
                }}
                onClick={clickable(edge) ? () => onEdgeCount!(edge.id) : undefined}
              >
                {label.text}
              </text>
            ) : null,
          )}
        </svg>

        {main('approved')}
        {main('dispatch')}
        {main('setup')}
        {main('build')}
        <div role="group" aria-label="Gate" style={{ gridRow: GATE_ROW, gridColumn: 2 }} className="flex flex-col gap-9 px-3 pt-7 pb-3 rounded-[12px] border border-line-2 bg-panel relative">
          <span className="absolute top-2 left-3 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3" aria-hidden="true">
            Gate
          </span>
          {block('checks')}
          {block('review')}
        </div>
        {side('needs_you')}
        {main('verified')}
        {main('landing')}
        {main('shipped')}
        {side('closed')}

        {/* The send-back edges are selectable like the stages: a wide, invisible stroke over each, after the blocks in tab order. */}
        {onSelectEdge && (
          <svg className="absolute left-0 top-0 z-[3] pointer-events-none overflow-visible" width={size.w} height={size.h} aria-label="Send-back edges" role="group">
            {routed
              .filter(({ edge }) => isSelectableEdge(edge))
              .map(({ edge, d }) => (
                <path
                  key={edge.id}
                  data-edge-hit={edge.id}
                  d={d}
                  role="button"
                  tabIndex={0}
                  aria-label={edgeSentence(edge, nodes)}
                  aria-current={edge.id === selectedEdge ? 'true' : undefined}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={12}
                  strokeLinejoin="round"
                  pointerEvents="stroke"
                  className="cursor-pointer outline-none focus-visible:stroke-[var(--color-accent)] focus-visible:[stroke-opacity:0.35] hover:stroke-[var(--color-accent)] hover:[stroke-opacity:0.18]"
                  onClick={() => onSelectEdge(edge.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectEdge(edge.id);
                    }
                  }}
                />
              ))}
          </svg>
        )}
      </div>

      <h2 className="sr-only">How work moves along the line</h2>
      <ul className="sr-only" aria-label="Edges">
        {drawnEdges.map((e) => (
          <li key={e.id} data-edge={e.id}>
            {edgeSentence(e, nodes)}
            {trace ? (e.traced ? `: taken${e.traced > 1 ? ` ${e.traced} times` : ''} by this run` : ': not taken by this run') : e.count ? `: ${e.count}` : stats ? ': not taken' : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
