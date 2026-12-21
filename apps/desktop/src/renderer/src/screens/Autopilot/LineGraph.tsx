import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { LineGraph as Graph, LineGraphEdge, LineGraphNode, LineNode } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { GATE_ROW, LINE_ICONS, LINE_LAYOUT, LOOP_BACK, edgeSentence, flowOrder, isSelectableEdge, laneRoom, routeEdges, stepNode, type Box } from './graph';

/** Space between the main column and the side column: room for the edges that go around an off stage and turn across. */
const SIDE_GAP = 96;
/** Space between rows: room for an arrow. */
const ROW_GAP = 36;

/** What a node says to a screen reader: its title, who runs it, its chips, and whether it is off. */
export function nodeLabel(n: LineGraphNode): string {
  return [n.title, `run by ${n.runBy}`, ...n.chips, ...(n.off ? ['off'] : [])].join(', ');
}

/**
 * The line drawn top to bottom: one `<button>` per stage, in flow order, laid out by CSS grid (the gate's stages in a
 * group box), and one SVG overlay with the edges, routed from the buttons' measured boxes (ResizeObserver). Arrow keys
 * move along the flow; Enter or a click selects a stage. A list only screen readers see names every edge.
 */
export function LineGraph({
  graph,
  selected,
  selectedEdge,
  onSelect,
  onSelectEdge,
}: {
  graph: Graph;
  selected: LineNode | undefined;
  /** A selected send-back edge (its id). */
  selectedEdge?: string | undefined;
  onSelect: (node: LineNode) => void;
  /** Selects a send-back edge: a click or Enter on its line (the gate's loops back to Build). */
  onSelectEdge?: (edge: string) => void;
}) {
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

  const routed = useMemo(() => routeEdges(graph.edges, boxes), [graph.edges, boxes]);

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
    return (
      <button
        key={id}
        type="button"
        ref={(el) => {
          if (el) buttons.current.set(id, el);
          else buttons.current.delete(id);
        }}
        data-node={id}
        aria-label={nodeLabel(n)}
        aria-current={isSelected ? 'true' : undefined}
        onClick={() => onSelect(id)}
        onKeyDown={(e) => onKeyDown(e, id)}
        style={place ? { gridRow: place.row, gridColumn: place.col, alignSelf: place.side ? 'center' : undefined } : undefined}
        className={cn(
          'relative z-[2] w-full min-w-0 text-left flex flex-col gap-1 px-3 py-2.5 rounded-[10px] border cursor-pointer font-[inherit] box-border',
          n.off ? 'border-dashed bg-ground text-ink-3' : 'bg-card text-ink',
          isSelected ? 'border-accent bg-selected' : n.off ? 'border-line-3 hover:border-line-hover' : 'border-line-2 hover:border-line-3',
        )}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Icon name={LINE_ICONS[id]} size={15} className={n.off ? 'text-ink-4' : isSelected ? 'text-accent' : 'text-ink-3'} />
          <span className={cn('font-semibold text-[13px] truncate', n.off ? 'text-ink-3' : 'text-ink')}>{n.title}</span>
          {n.off && <span className="ml-auto shrink-0 text-[10.5px] font-semibold tracking-[0.06em] uppercase text-ink-3">Off</span>}
        </span>
        <span className="text-[12px] text-ink-3 truncate">{n.runBy}</span>
        {n.chips.length > 0 && (
          <span className="flex flex-wrap gap-1 mt-0.5">
            {n.chips.map((c) => (
              <span key={c} className={cn('px-1.5 py-px rounded-[6px] text-[11px] whitespace-nowrap', n.off ? 'border border-line-2 text-ink-3' : 'bg-selected text-ink-2')}>
                {c}
              </span>
            ))}
          </span>
        )}
      </button>
    );
  };

  const main = (id: LineNode) => block(id, { row: LINE_LAYOUT[id].row, col: 2 });
  const side = (id: LineNode) => block(id, { row: LINE_LAYOUT[id].row, col: 4, side: true });
  const touches = (e: LineGraphEdge) => e.id === selectedEdge || (selected !== undefined && (e.from === selected || e.to === selected));
  const lane = laneRoom(graph.edges);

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
                d={d}
                fill="none"
                stroke={`var(--color-${colour})`}
                strokeWidth={touches(edge) ? 1.7 : 1.4}
                strokeDasharray={LOOP_BACK.has(edge.kind) ? '5 4' : undefined}
                strokeLinejoin="round"
                markerEnd={`url(#${uid}-arrow-${colour})`}
              />
            );
          })}
          {routed.map(({ edge, label }) =>
            label ? (
              <text key={`${edge.id}-label`} x={label.x} y={label.y} transform={`rotate(-90 ${label.x} ${label.y})`} textAnchor="middle" fontSize={11} fill="var(--color-ink-3)">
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
        {graph.edges.map((e) => (
          <li key={e.id}>{edgeSentence(e, nodes)}</li>
        ))}
      </ul>
    </div>
  );
}
