import { useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { LINE_GATE_NODES, type LineGraph as Graph, type LineGraphNode, type LineNode } from '@oide/protocol';
import { Icon, cn } from '@oide/ui';
import { plural } from '../../lib/format';
import { StageText, nodeLabel } from './LineGraph';
import { LOOP_BACK, flowOrder, isSelectableEdge, stepNode } from './graph';
import { edgeLine, nodeStatText, timeFill, type DrawnEdge, type LineStats, type LiveMarker } from './runs';

/** Dots drawn for a stage's agents at most; the words beside them count all. */
const MAX_DOTS = 5;

/**
 * The line on a phone (wiki screen-autopilot.md › On a phone): one column as wide as the screen, every stage a block in
 * flow order. An arrow to the next block is drawn between the two, with its count; every other arrow is a line of text on
 * the stage it leaves (`edgeLine`), with the number and the note the drawing puts on it. A tap on a stage or a send-back opens its
 * details, one on another counted arrow the runs that took it: what a click does on the drawing (`LineGraph`). Agents
 * are counted on their stage; the stage's sheet lists them.
 */
export function LineColumn({
  graph,
  edges,
  selected,
  selectedEdge,
  onSelect,
  onSelectEdge,
  onEdgeCount,
  stats,
  statText,
  live,
  trace,
  outlined,
}: {
  graph: Graph;
  edges: readonly DrawnEdge[];
  selected: LineNode | undefined;
  selectedEdge: string | undefined;
  onSelect: (node: LineNode) => void;
  onSelectEdge: (edge: string) => void;
  /** Absent while a change is compared: its counts are two ranges', not one list of runs. */
  onEdgeCount?: ((edge: string) => void) | undefined;
  stats: LineStats | undefined;
  statText?: Partial<Record<LineNode, string>> | undefined;
  live: Partial<Record<LineNode, LiveMarker[]>>;
  trace?: ReadonlySet<LineNode> | undefined;
  outlined?: LineNode | undefined;
}) {
  const nodes = useMemo(() => flowOrder(graph.nodes), [graph.nodes]);
  const order = useMemo(() => nodes.map((n) => n.id), [nodes]);
  const buttons = useRef(new Map<LineNode, HTMLButtonElement>());
  const maxShare = Math.max(0, ...Object.values(stats?.nodes ?? {}).map((s) => s.share));
  const titleOf = (id: LineNode) => nodes.find((n) => n.id === id)?.title ?? id;
  /** The arrow between a stage and the block below it, when work goes on that way. */
  const down = (i: number) => edges.find((e) => e.kind === 'flow' && e.from === order[i] && e.to === order[i + 1]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, id: LineNode) => {
    const next = stepNode(order, id, e.key);
    if (!next) return;
    e.preventDefault();
    buttons.current.get(next)?.focus();
  };

  /** An arrow, a button where the arrow or its count is one on the drawing. `short`: only its count shows, the rest is its name. */
  const arrow = (e: DrawnEdge, icon: ReactNode, short = false) => {
    const text = edgeLine(e, titleOf(e.to), Boolean(trace));
    const counted = Boolean(onEdgeCount && !trace && e.count && (e.n ?? 0) > 0);
    const onClick = isSelectableEdge(e) ? () => onSelectEdge(e.id) : counted ? () => onEdgeCount!(e.id) : undefined;
    const strong = trace ? Boolean(e.traced) : e.id === selectedEdge;
    const look = cn(
      'w-full box-border px-3 flex items-center gap-2 text-left text-[12.5px] leading-normal tabular-nums',
      strong ? 'text-accent' : e.count || e.traced ? 'text-ink-2' : 'text-ink-3',
      // On a stage that is dimmed itself, not twice.
      trace && !e.traced && (short || trace.has(e.from)) && 'opacity-60',
    );
    const body = (
      <>
        {icon}
        {short ? (
          <>
            {e.count && <span aria-hidden="true">{e.count}</span>}
            <span className="sr-only">{text}</span>
          </>
        ) : (
          <span className="flex-1 min-w-0">{text}</span>
        )}
        {onClick && <Icon name="chevron-right" size={14} className="shrink-0 text-ink-3" />}
      </>
    );
    return onClick ? (
      <button type="button" data-edge={e.id} aria-current={e.id === selectedEdge ? 'true' : undefined} onClick={onClick} className={cn(look, 'min-h-11 py-1 bg-transparent border-0 font-[inherit] cursor-pointer')}>
        {body}
      </button>
    ) : (
      <div data-edge={e.id} className={cn(look, 'py-1.5')}>
        {body}
      </div>
    );
  };

  const stage = (n: LineGraphNode, i: number) => {
    const s = stats?.nodes[n.id];
    const stat = statText ? statText[n.id] : nodeStatText(n.id, s);
    const isSelected = selected === n.id;
    const traced = trace?.has(n.id);
    const changed = outlined === n.id;
    const agents = live[n.id] ?? [];
    const here = agents.length ? `${plural(agents.length, 'agent')} here` : undefined;
    const fill = !isSelected && !n.off && s ? timeFill(s.share, maxShare) : undefined;
    const next = down(i);
    const others = edges.filter((e) => e.from === n.id && e !== next);
    return (
      <li key={n.id} className="flex flex-col">
        <div
          style={{ ...(fill ? { backgroundColor: fill } : {}), ...(changed ? { outline: '2px dashed var(--color-accent)', outlineOffset: 2 } : {}) }}
          className={cn(
            'rounded-[10px] border',
            n.off ? 'border-dashed bg-ground' : 'bg-card',
            isSelected ? 'border-accent bg-selected' : traced ? 'border-accent' : n.off ? 'border-line-3' : 'border-line-2',
            trace && !traced && 'opacity-60',
          )}
        >
          <button
            type="button"
            ref={(el) => {
              if (el) buttons.current.set(n.id, el);
              else buttons.current.delete(n.id);
            }}
            data-node={n.id}
            aria-label={[nodeLabel(n, stat, changed), ...(here ? [here] : [])].join(', ')}
            aria-current={isSelected ? 'true' : undefined}
            data-traced={trace ? String(Boolean(traced)) : undefined}
            data-changed={changed ? 'true' : undefined}
            onClick={() => onSelect(n.id)}
            onKeyDown={(e) => onKeyDown(e, n.id)}
            className="w-full min-h-11 box-border text-left flex flex-col gap-1 px-3 py-2.5 rounded-[10px] border-0 bg-transparent cursor-pointer font-[inherit]"
          >
            <StageText node={n} stat={stat} selected={isSelected} wrap />
            {here && (
              <span data-agents={n.id} className="flex items-center gap-1.5 mt-0.5 text-[12px] text-ink-2">
                {agents.slice(0, MAX_DOTS).map((a) => (
                  <span key={a.agentId} aria-hidden="true" className="w-2 h-2 rounded-full" style={{ background: a.color }} />
                ))}
                {here}
              </span>
            )}
          </button>
          {others.length > 0 && (
            <ul aria-label={`From ${n.title}`} className="m-0 p-0 list-none">
              {others.map((e) => (
                <li key={e.id} className={cn('border-t border-line-2', LOOP_BACK.has(e.kind) && 'border-dashed')}>
                  {arrow(e, <Icon name={LOOP_BACK.has(e.kind) ? 'arrow-up' : 'arrow-down'} size={14} className="shrink-0" />)}
                </li>
              ))}
            </ul>
          )}
        </div>
        {next ? arrow(next, <Icon name="arrow-down" size={14} className="shrink-0" />, true) : i < nodes.length - 1 && <div className="h-3" />}
      </li>
    );
  };

  const gate = nodes.flatMap((n, i) => (LINE_GATE_NODES.includes(n.id) ? [i] : []));
  const first = gate[0] ?? nodes.length;
  const last = gate[gate.length - 1] ?? -1;
  const list = (from: number, to: number) => <ol className="m-0 p-0 list-none">{nodes.slice(from, to).map((n, k) => stage(n, from + k))}</ol>;
  return (
    <div data-testid="line-column" className="px-4 pt-3 pb-6">
      {list(0, first)}
      <div role="group" aria-label="Gate" className="px-2 pt-2 mb-3 rounded-[12px] border border-line-2 bg-panel">
        <span aria-hidden="true" className="block px-1 pb-2 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">
          Gate
        </span>
        {list(first, last + 1)}
      </div>
      {list(last + 1, nodes.length)}
    </div>
  );
}
