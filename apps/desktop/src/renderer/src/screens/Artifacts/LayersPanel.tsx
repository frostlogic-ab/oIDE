/**
 * The Layers panel (screen-artifacts.md › Layers panel): the design page's elements as a tree, left
 * of the preview in a design's open view (Preview), shown with the toolbar's Layers button or Alt+1.
 * The tree comes from the frame (`oide-tree`, Comments.tsx); this component only draws it and says
 * what the user did: select a row (the Select tool selects that element), rename it (F2), act on it
 * (the row menu, a right-click or the keys: Ctrl/Cmd+D, Del, Ctrl/Cmd+G, Shift+Ctrl/Cmd+G,
 * Ctrl/Cmd+[ / ]), drop a dragged row before, after or into another (an accent line shows where), or
 * hide it in the preview (the eye; "N hidden · Show all" shows them all again). A filter field finds
 * rows by name, tag or kind (with their frames, opened); Shift+click selects a range of rows,
 * Ctrl/Cmd+click adds or takes out one; Alt+click on a chevron (or Alt+Right / Alt+Left) opens or
 * closes every branch. With `assets`, its header has two tabs: Layers and Assets (AssetsPanel.tsx:
 * the design's blocks and images to insert).
 */
import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { LayersAction, PreviewTree, PreviewTreeKind, PreviewTreeNode } from '@oide/protocol';
import { Button, ContextMenu, Icon, IconButton, Menu, cn, type IconName, type MenuItem } from '@oide/ui';
import { ResizableAside } from '../../components/ResizableAside';
import { PANELS } from '../../lib/panels';
import { usePhone, useTouch } from '../../lib/phone';
import { ancestorsOf, branchRows, dropZoneAt, filterRows, openByDefault, planDrop, rangeRows, rowKey, treeShape, visibleRows, type DropZone } from './layersModel';

const KIND_ICON: Record<PreviewTreeKind, IconName> = { frame: 'frame', text: 'text', image: 'image', button: 'button', input: 'input', svg: 'vector' };
const KIND_LABEL: Record<PreviewTreeKind, string> = { frame: 'frame', text: 'text', image: 'image', button: 'button', input: 'field', svg: 'vector' };
const INDENT = 12;
const PAD = 6;
const MOD = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+';

export interface LayersPanelProps {
  /** The frame's tree, or null until it reports one. */
  tree: PreviewTree | null;
  /** The selected row (the Select tool's selection), or null. */
  selected: number | null;
  /** Rows selected with it (Shift+click in the preview; Shift+ or Ctrl/Cmd+click here). */
  also?: readonly number[];
  /** A row picked; `add`: Ctrl/Cmd+click, add it to the selection (or take it out). */
  onSelect: (i: number, add?: boolean) => void;
  /** Shift+click: select these rows (the one clicked last). */
  onSelectRange?: (rows: number[]) => void;
  /** "Show all": show every row hidden in the preview again. */
  onShowAll?: () => void;
  /** The filter was used (once per panel). */
  onFilter?: () => void;
  onAction: (action: LayersAction, i: number) => void;
  onRename: (i: number, name: string) => void;
  onDrop: (drag: number, target: number, zone: DropZone) => void;
  onHide: (i: number, hidden: boolean) => void;
  onClose: () => void;
  /** Why changes here go to the agent as requests (a React design, a page without the source map). */
  note?: string;
  /** Why nothing can be changed now (unsaved Code edits). */
  blocked?: string;
  /** The Assets tab's content (AssetsPanel.tsx); with it the header has Layers | Assets tabs. */
  assets?: ReactNode;
  tab?: 'layers' | 'assets';
  onTab?: (tab: 'layers' | 'assets') => void;
  /** On a phone Layers and Design are sheets, one at a time: this one's header leads to the other. */
  onDesign?: () => void;
}

/** A row's name: the page's own, else its tag. */
const nameOf = (n: PreviewTreeNode) => n.name || n.tag;

export function LayersPanel({ tree, selected, also = [], onSelect, onSelectRange, onShowAll, onFilter, onAction, onRename, onDrop, onHide, onClose, note, blocked, assets, tab = 'layers', onTab, onDesign }: LayersPanelProps) {
  const phone = usePhone();
  const touch = useTouch();
  const headingId = useId();
  const assetsTabId = useId();
  const filterId = useId();
  const nodes = useMemo(() => tree?.nodes ?? [], [tree]);
  const shape = useMemo(() => treeShape(nodes), [nodes]);
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => filterRows(nodes, shape, query), [nodes, shape, query]);
  const filtering = query.trim() !== '';
  const filterTracked = useRef(false);
  const hiddenCount = useMemo(() => nodes.filter((n) => n.hidden).length, [nodes]);
  /** Where a Shift+click range starts: the last row clicked without Shift. */
  const anchor = useRef<number | null>(null);
  /** Rows opened or closed by hand, by their key (a source survives a new tree). */
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const isOpen = (i: number) => toggled[rowKey(nodes, i)] ?? openByDefault(nodes[i]!);
  // The selection's ancestors open, so its row shows.
  useEffect(() => {
    if (selected === null || !nodes[selected]) return;
    const shut = ancestorsOf(shape, selected).filter((a) => !(toggled[rowKey(nodes, a)] ?? openByDefault(nodes[a]!)));
    if (shut.length) setToggled((t) => ({ ...t, ...Object.fromEntries(shut.map((a) => [rowKey(nodes, a), true])) }));
  }, [selected, nodes, shape, toggled]);
  // Filtering shows the rows found and their frames (opened); else the tree as opened by hand.
  const rows = filtering ? filtered.rows : visibleRows(nodes, shape, isOpen);
  /** Open or close every branch (Alt+click on a chevron). */
  const setAllOpen = (open: boolean) => setToggled(Object.fromEntries(branchRows(shape).map((b) => [rowKey(nodes, b), open])));

  /** The row with the roving tab stop (follows the selection). */
  const [focus, setFocus] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected === null) return;
    setFocus(selected);
    // Selected in the preview: its row comes into view (once its ancestors have opened).
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-row="${selected}"]`)?.scrollIntoView?.({ block: 'nearest' }));
  }, [selected]);
  const focusRow = focus !== null && rows.includes(focus) ? focus : (rows[0] ?? null);
  const moveTo = (i: number | undefined) => {
    if (i === undefined) return;
    setFocus(i);
    onSelect(i);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus());
  };
  const setOpen = (i: number, open: boolean) => setToggled((t) => ({ ...t, [rowKey(nodes, i)]: open }));

  const [renaming, setRenaming] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; row: number } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<{ row: number; zone: DropZone } | null>(null);

  const actionOf = (e: KeyboardEvent): LayersAction | null => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && !e.altKey && !e.shiftKey && k === 'd') return 'duplicate';
    if (mod && !e.altKey && k === 'g') return e.shiftKey ? 'ungroup' : 'group';
    if (mod && !e.altKey && (k === '[' || e.code === 'BracketLeft')) return 'move_up';
    if (mod && !e.altKey && (k === ']' || e.code === 'BracketRight')) return 'move_down';
    if (!mod && !e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) return 'delete';
    return null;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>, i: number) => {
    if (renaming !== null) return;
    const at = rows.indexOf(i);
    const act = actionOf(e);
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      onAction(act, i);
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !filtering) {
      e.preventDefault();
      setAllOpen(e.key === 'ArrowRight');
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const kids = shape.children[i]!;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        moveTo(rows[at + 1]);
        break;
      case 'ArrowUp':
        e.preventDefault();
        moveTo(rows[at - 1]);
        break;
      case 'Home':
        e.preventDefault();
        moveTo(rows[0]);
        break;
      case 'End':
        e.preventDefault();
        moveTo(rows[rows.length - 1]);
        break;
      case 'ArrowRight':
        e.preventDefault();
        if (kids.length && !filtering && !isOpen(i)) setOpen(i, true);
        else if (kids.length) moveTo(kids[0]);
        break;
      case 'ArrowLeft': {
        e.preventDefault();
        const p = shape.parent[i] ?? -1;
        if (kids.length && !filtering && isOpen(i)) setOpen(i, false);
        else if (p !== -1) moveTo(p);
        break;
      }
      case 'F2':
        e.preventDefault();
        if (!blocked) setRenaming(i);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        onSelect(i);
        break;
    }
  };

  const items = (i: number): MenuItem[] => {
    const n = nodes[i]!;
    const off = blocked;
    return [
      { id: 'rename', label: 'Rename', hint: 'F2', icon: 'pencil', disabled: !!off, title: off, onSelect: () => setRenaming(i) },
      { id: 'duplicate', label: 'Duplicate', hint: `${MOD}D`, icon: 'copy', disabled: !!off, title: off, onSelect: () => onAction('duplicate', i) },
      { id: 'group', label: 'Group into a frame', hint: `${MOD}G`, icon: 'frame', disabled: !!off, title: off, onSelect: () => onAction('group', i) },
      { id: 'ungroup', label: 'Ungroup', hint: `Shift+${MOD}G`, disabled: !!off || !shape.children[i]!.length, title: off, onSelect: () => onAction('ungroup', i) },
      { id: 'up', label: 'Move up', hint: `${MOD}[`, icon: 'arrow-up', disabled: !!off, title: off, onSelect: () => onAction('move_up', i) },
      { id: 'down', label: 'Move down', hint: `${MOD}]`, icon: 'arrow-down', disabled: !!off, title: off, onSelect: () => onAction('move_down', i) },
      { id: 'hide', label: n.hidden ? 'Show in preview' : 'Hide in preview', icon: n.hidden ? 'eye' : 'eye-off', onSelect: () => onHide(i, !n.hidden) },
      { id: 'delete', label: 'Delete', hint: 'Del', icon: 'trash', danger: true, disabled: !!off, title: off, onSelect: () => onAction('delete', i) },
    ];
  };

  const dragOver = (e: DragEvent<HTMLDivElement>, i: number) => {
    if (drag === null || !tree) return;
    const r = e.currentTarget.getBoundingClientRect();
    const zone = dropZoneAt(r.height > 0 ? (e.clientY - r.top) / r.height : 0, nodes[i]!);
    if (!planDrop(tree, drag, i, zone).ok) {
      if (over) setOver(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (over?.row !== i || over.zone !== zone) setOver({ row: i, zone });
  };
  const endDrag = () => {
    setDrag(null);
    setOver(null);
  };

  return (
    <ResizableAside panel={PANELS.artifactsLayers} sheet={{ open: true, half: true, onClose, title: 'Layers' }} aria-labelledby={tab === 'assets' ? assetsTabId : headingId} className="min-h-0 flex flex-col rounded-xl border border-line-2 bg-panel box-border overflow-hidden mr-3">
      <div className="h-9 phone:h-11 shrink-0 flex items-center gap-2 pl-3 pr-1.5 phone:pr-0 border-b border-line">
        <Icon name={tab === 'assets' ? 'frame' : 'layers'} size={14} className="text-ink-3" />
        {assets ? (
          <div role="tablist" aria-label="Layers panel" className="flex-1 flex items-center gap-1" onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const next = tab === 'assets' ? 'layers' : 'assets';
            onTab?.(next);
            requestAnimationFrame(() => document.getElementById(next === 'assets' ? assetsTabId : headingId)?.focus());
          }}>
            {(['layers', 'assets'] as const).map((t) => (
              <button
                key={t}
                id={t === 'assets' ? assetsTabId : headingId}
                type="button"
                role="tab"
                aria-selected={tab === t}
                tabIndex={tab === t ? 0 : -1}
                onClick={() => onTab?.(t)}
                className={cn('h-6 touch:min-h-11 touch:min-w-11 px-1.5 rounded-sm border-0 bg-transparent text-[12.5px] font-semibold cursor-pointer', tab === t ? 'text-ink' : 'text-ink-3 hover:text-ink-2')}
              >
                {t === 'assets' ? 'Assets' : 'Layers'}
              </button>
            ))}
          </div>
        ) : (
          <h2 id={headingId} className="m-0 flex-1 text-[12.5px] font-semibold text-ink">
            Layers
          </h2>
        )}
        {phone && onDesign && (
          <Button size={28} variant="ghost" onClick={onDesign}>
            Design
          </Button>
        )}
        <IconButton icon="close" aria-label={touch ? 'Close Layers' : 'Close Layers (Alt+1)'} title="Close Layers (Alt+1)" size={28} iconSize={14} onClick={onClose} />
      </div>
      {tab === 'assets' && assets ? (
        <div role="tabpanel" aria-labelledby={assetsTabId} className="flex-1 min-h-0 flex flex-col">
          {assets}
        </div>
      ) : (
      <>
      {(note || blocked) && (
        <p role="note" className="m-0 px-3 py-2 border-b border-line text-[11.5px] text-ink-3">
          {blocked ?? note}
        </p>
      )}
      {tree && (
        <div className="shrink-0 flex flex-col gap-1 px-2 py-1.5 border-b border-line">
          <div className="relative flex items-center">
            <Icon name="search" size={12} className="absolute left-2 text-ink-3 pointer-events-none" />
            <label htmlFor={filterId} className="sr-only">
              Filter layers
            </label>
            <input
              id={filterId}
              type="search"
              value={query}
              placeholder="Filter layers"
              maxLength={100}
              onChange={(e) => {
                setQuery(e.target.value);
                if (e.target.value.trim() && !filterTracked.current) {
                  filterTracked.current = true;
                  onFilter?.();
                }
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  setQuery('');
                } else if (e.key === 'ArrowDown' && rows.length) {
                  e.preventDefault();
                  list.current?.querySelector<HTMLElement>(`[data-row="${rows[0]}"]`)?.focus();
                }
              }}
              className="w-full h-6 touch:min-h-11 pl-6 pr-2 rounded-md border border-line-3 bg-card text-ink text-[12px] placeholder:text-ink-3 outline-none focus:border-accent"
            />
          </div>
          {hiddenCount > 0 && (
            <div className="flex items-center gap-1 text-[11.5px] text-ink-3">
              <Icon name="eye-off" size={12} className="shrink-0" />
              <span>{hiddenCount} hidden in the preview</span>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => onShowAll?.()} className="h-5 touch:min-h-11 px-1 rounded-sm border-0 bg-transparent text-link text-[11.5px] cursor-pointer hover:underline">
                Show all
              </button>
            </div>
          )}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-auto py-1">
        {!tree ? (
          <p className="m-0 px-3 py-2 text-[12px] text-ink-3">Reading the page…</p>
        ) : !rows.length ? (
          <p className="m-0 px-3 py-2 text-[12px] text-ink-3">{filtering ? `No layers match “${query.trim()}”.` : 'This page has no elements yet.'}</p>
        ) : (
          <div ref={list} role="tree" aria-label="Layers" aria-multiselectable="true" className="relative">
            {rows.map((i) => {
              const n = nodes[i]!;
              const kids = shape.children[i]!.length;
              const open = kids > 0 && (filtering || isOpen(i));
              const context = filtering && !filtered.match.has(i);
              const sel = i === selected || also.includes(i);
              const tab = i === focusRow;
              const drop = over?.row === i ? over.zone : null;
              const left = PAD + n.depth * INDENT;
              return (
                <div
                  key={rowKey(nodes, i)}
                  data-row={i}
                  role="treeitem"
                  aria-level={n.depth + 1}
                  aria-expanded={kids ? open : undefined}
                  aria-selected={sel}
                  aria-label={`${nameOf(n)}, ${KIND_LABEL[n.kind]}${n.hidden ? ', hidden in preview' : ''}`}
                  tabIndex={tab ? 0 : -1}
                  // A finger held on a row opens its menu, which also moves it.
                  draggable={renaming !== i && !blocked && !touch}
                  onClick={(e) => {
                    setFocus(i);
                    if (e.shiftKey && onSelectRange) {
                      onSelectRange(rangeRows(rows, anchor.current ?? selected, i));
                      return;
                    }
                    anchor.current = i;
                    onSelect(i, e.ctrlKey || e.metaKey || (e.shiftKey && !onSelectRange));
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setFocus(i);
                    onSelect(i);
                    setMenu({ at: { x: e.clientX, y: e.clientY }, row: i });
                  }}
                  onKeyDown={(e) => onKey(e, i)}
                  onDragStart={(e) => {
                    setDrag(i);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', nameOf(n));
                  }}
                  onDragOver={(e) => dragOver(e, i)}
                  onDragLeave={() => over?.row === i && setOver(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (drag !== null && drop) onDrop(drag, i, drop);
                    endDrag();
                  }}
                  onDragEnd={endDrag}
                  className={cn(
                    'group/row relative h-7 touch:h-11 flex items-center gap-1.5 pr-1 touch:pr-0 text-[12.5px] cursor-default outline-none select-none focus-visible:shadow-[inset_0_0_0_1px_var(--color-accent)]',
                    sel ? 'bg-selected text-ink' : 'text-ink-2 hover:bg-raised hover:text-ink',
                    drop === 'into' && 'shadow-[inset_0_0_0_1px_var(--color-accent)]',
                    n.hidden && 'opacity-60',
                    context && !sel && 'text-ink-3',
                    drag === i && 'opacity-50',
                  )}
                  style={{ paddingLeft: left }}
                >
                  {drop && drop !== 'into' && (
                    <span aria-hidden="true" data-testid="layers-drop-line" className={cn('absolute right-1 h-0.5 rounded-full bg-accent pointer-events-none', drop === 'before' ? 'top-0' : 'bottom-0')} style={{ left }} />
                  )}
                  <span
                    aria-hidden="true"
                    title={kids && !filtering ? `${open ? 'Close' : 'Open'} (Alt+click: all)` : undefined}
                    className="w-4 h-4 touch:w-7 touch:h-11 touch:-mr-1.5 shrink-0 flex items-center justify-center text-ink-3"
                    onClick={(e) => {
                      if (!kids || filtering) return;
                      e.stopPropagation();
                      if (e.altKey) setAllOpen(!open);
                      else setOpen(i, !open);
                    }}
                  >
                    {kids > 0 && <Icon name="chevron-right" size={12} className={cn('transition-transform duration-100', open && 'rotate-90')} />}
                  </span>
                  <Icon name={KIND_ICON[n.kind]} size={13} className="shrink-0 text-ink-3" />
                  {renaming === i ? (
                    <RenameInput
                      initial={n.name}
                      label={`Rename ${nameOf(n)}`}
                      onDone={(name) => {
                        setRenaming(null);
                        requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus());
                        if (name !== null && name !== n.name) onRename(i, name);
                      }}
                    />
                  ) : (
                    <span className="flex-1 min-w-0 truncate" title={`<${n.tag}>${n.name ? ` ${n.name}` : ''}`} onDoubleClick={() => !blocked && setRenaming(i)}>
                      {nameOf(n)}
                    </span>
                  )}
                  <button
                    type="button"
                    tabIndex={tab ? 0 : -1}
                    aria-label={n.hidden ? `Show ${nameOf(n)} in preview` : `Hide ${nameOf(n)} in preview`}
                    aria-pressed={!!n.hidden}
                    title={n.hidden ? 'Show in preview' : 'Hide in preview (not saved)'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onHide(i, !n.hidden);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    className={cn(
                      'w-5 h-5 touch:w-11 touch:h-11 shrink-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink',
                      !n.hidden && !sel && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 touch:opacity-100',
                    )}
                  >
                    <Icon name={n.hidden ? 'eye-off' : 'eye'} size={13} />
                  </button>
                  <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className={cn(!sel && 'opacity-0 group-hover/row:opacity-100 focus-within:opacity-100 touch:opacity-100')}>
                    <Menu
                      label={`Actions for ${nameOf(n)}`}
                      align="end"
                      portal
                      triggerClassName="w-5 h-5 px-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 cursor-pointer hover:bg-raised hover:text-ink"
                      trigger={<Icon name="more" size={16} />}
                      items={items(i)}
                    />
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {tree?.truncated && <p className="m-0 px-3 py-2 text-[11.5px] text-ink-3">Showing the first 2000 layers, 30 levels deep.</p>}
      </div>
      </>
      )}
      {menu && nodes[menu.row] && <ContextMenu at={menu.at} label={`Actions for ${nameOf(nodes[menu.row]!)}`} items={items(menu.row)} onClose={() => setMenu(null)} />}
    </ResizableAside>
  );
}

/** F2: the row's name in a field; Enter or a click away keeps it ('' removes the name), Esc gives up. */
function RenameInput({ initial, label, onDone }: { initial: string; label: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name === null ? null : name.replace(/[\r\n<>]/g, ' ').trim().slice(0, 100));
  };
  return (
    <input
      autoFocus
      aria-label={label}
      value={value}
      maxLength={100}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(value)}
      onClick={(e) => e.stopPropagation()}
      className="flex-1 min-w-0 h-5 touch:h-10 px-1 rounded-sm border border-accent bg-card text-ink text-[12.5px] outline-none"
    />
  );
}
