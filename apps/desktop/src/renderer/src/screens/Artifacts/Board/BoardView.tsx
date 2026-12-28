/**
 * The columns of a kanban board (ADR 0022). Cards drag between and within columns (HTML drag and
 * drop); every move also works from the keyboard (Alt+arrows on a card, or its "Move" menu), and
 * columns reorder by dragging their header or from the column menu. Every change is a board operation
 * (`apply`), the same ones agents send with board_update. A column can collapse to a narrow strip: a
 * person's view preference kept on this computer (collapsedColumns.ts), never in the board file.
 *
 * With a finger nothing drags: a card and a column move from their `···` menu, which a long press opens too. On a
 * phone a column nearly fills the screen, and the row of names above goes to one (kanban-boards.md › On a phone).
 */
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { BOARD_COLORS, acceptanceCriteria, boardPlanColumn, blockersOf, type AutopilotHoldReason, isBlocked, resolveRoles, type AgentSummary, type BoardCard, type BoardColumn, type BoardOp, type BoardOpResult, type KanbanBoard } from '@oide/protocol';
import { Button, Dialog, Icon, Menu, Select, StatusDot, Tooltip, cn, useContextMenu, type ContextMenuBinding, type MenuItem } from '@oide/ui';
import { plural } from '../../../lib/format';
import { usePhone, useTouch, useTurned } from '../../../lib/phone';
import { isImeComposing } from '../../../lib/ime';
import { cardChips, cardStyle, cardsToApprove, chipStyle, COLOR_LABEL, dropIndex, laneStyle, triageStateOf, type CardApproval } from './boardModel';
import { OnceTip } from '../../../components/OnceTip';
import { trackBoardColumnCollapsed, trackContextMenuOpened } from '../../../lib/telemetry';
import { AgentStateText } from './AgentStateText';
import { cardAgentState } from './agentState';
import { DeleteCardDialog } from './DeleteCardDialog';
import { useCollapsedColumns, useCollapsedOf } from './collapsedColumns';
import { TIP_TRIGGER, TipLines } from '../../../components/TipLines';
import { APPROVAL_TIPS, BLOCKED_TIP, NEEDS_YOU_CHIP_TIP, NEXT_CHIP_TIP, NO_CRITERIA_TIP, TRIAGING_CHIP_TIP, approvalTip, blockedTip, nextChipTip } from '../../../lib/badgeTips';

const CARD_TYPE = 'application/x-oide-board-card';
const COLUMN_TYPE = 'application/x-oide-board-column';

/** A 24px chip on touch, with a hit area as high as fits between the rows of chips: a tap shows what it means. */
const CHIP_TOUCH = 'touch:h-6 touch:leading-[22px] touch:relative touch:z-1';
const CHIP_HIT = 'touch:after:absolute touch:after:-inset-x-0.5 touch:after:-inset-y-1';

export interface BoardViewProps {
  /** The board artifact's id: which columns this person collapsed is kept per board. */
  boardId: string;
  board: KanbanBoard;
  /** Cards to show (a search narrows them); drag and drop is off while searching. */
  cards: readonly BoardCard[];
  searching: boolean;
  /** Cards added here that main has not confirmed yet (their ids are stand-ins): not movable yet. */
  pendingIds: ReadonlySet<string>;
  selectedCardId: string | null;
  agents: Record<string, AgentSummary | undefined>;
  /** A person's approvals of queue cards (ADR 0037); null while loading (no chips then). */
  approvals?: Record<string, CardApproval> | null;
  /** With Autopilot on (ADR 0039): the card in the queue that starts first. */
  nextCardId?: string | undefined;
  /** The next card really starts once a slot is free: not paused, the project trusted, the CLI signed in. */
  nextStarts?: boolean;
  /** Why Autopilot holds right now (`paused` while paused everywhere), for the Next chip's tooltip. */
  nextHolding?: AutopilotHoldReason | undefined;
  /**
   * Triage gates dispatch on this board (ADR 0057: Autopilot on and Settings › Agents › Autopilot › Triage approved
   * cards on): approved queue cards show Triaging or Needs you, and the Next chip only on a card triaged ready.
   */
  triageOn?: boolean;
  /** Start triage under the plan column (kanban-boards.md › Triage proposed cards); absent: no button. */
  planTriage?: PlanTriage | undefined;
  onOpenCard: (id: string) => void;
  /** Approve in the menu of a queue card without a valid approval (ADR 0037); absent: not offered. */
  onApprove?: ((cardId: string) => Promise<boolean>) | undefined;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  /** Says something to screen readers (a card moved). */
  announce: (message: string) => void;
}

/**
 * The plan column's Start triage button (kanban-boards.md › Triage proposed cards): shown only under the column
 * `boardPlanColumn` returns, whatever it is called.
 */
export interface PlanTriage {
  /** A proposed triage is live on the board: the button reads Triaging… and `onClick` opens it. */
  live: boolean;
  /** Why it cannot start here (no project, not the current version); the empty column is BoardView's own reason. */
  blocked?: string | undefined;
  /** Main has not answered the last click yet. */
  starting?: boolean;
  onClick: () => void;
}

type Drag = { kind: 'card'; id: string } | { kind: 'column'; id: string } | null;

/** With triage on, only a card triaged ready (or oIDE's own fixer card, which triage skips) may show the Next chip. */
function triageLetsStart(approvals: Record<string, CardApproval> | null, cardId: string, triageOn: boolean): boolean {
  if (!triageOn || !approvals) return true;
  const t = triageStateOf(approvals[cardId], true);
  return t !== 'pending' && t !== 'needs_person';
}

export function BoardView({ boardId, board, cards, searching, pendingIds, selectedCardId, agents, approvals = null, nextCardId, nextStarts = false, nextHolding, triageOn = false, planTriage, onOpenCard, onApprove, apply, announce }: BoardViewProps) {
  const queue = resolveRoles(board).queue;
  const toApprove = new Set(cardsToApprove(board, approvals).map((c) => c.id));
  const planColumnId = planTriage ? boardPlanColumn(board)?.id : undefined;
  const [drag, setDrag] = useState<Drag>(null);
  /** Where a dragged card would land: column and index among the other cards. */
  const [target, setTarget] = useState<{ column: string; index: number } | null>(null);
  const [columnTarget, setColumnTarget] = useState<number | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [newColumn, setNewColumn] = useState<string | null>(null);
  /** The card whose tile menu asked to delete it: the confirm dialog is open. */
  const [deleting, setDeleting] = useState<BoardCard | null>(null);
  const collapsedIds = useCollapsedOf(boardId);
  const collapsed = new Set(collapsedIds);
  /** What to focus after the next render (a selector): a card moved by keyboard re-renders in another list. */
  const focusAfter = useRef<string | null>(null);
  /** ...without scrolling to it: a card moved by touch leaves the person where they are. */
  const focusInPlace = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const touch = useTouch();
  const turned = useTurned();
  /** On a phone: the column at the left edge, marked in the row of names. */
  const [columnInView, setColumnInView] = useState<string | null>(null);
  /** The column a name was tapped for: shown after the render that expands it. */
  const jumpTo = useRef<string | null>(null);

  useLayoutEffect(() => {
    const selector = focusAfter.current;
    if (!selector) return;
    const el = root.current?.querySelector<HTMLElement>(selector);
    if (el) {
      el.focus({ preventScroll: focusInPlace.current });
      focusAfter.current = null;
      focusInPlace.current = false;
    }
  });

  const columnEls = () => [...(root.current?.querySelectorAll<HTMLElement>('[data-column-id]') ?? [])];
  /** How far (px) a column's left edge is from the board's: 0 when it is snapped into place. */
  const fromEdge = (el: HTMLElement) => el.getBoundingClientRect().left - (root.current?.getBoundingClientRect().left ?? 0);
  const onBoardScroll = () => {
    if (!phone) return;
    const [first, ...rest] = columnEls();
    if (first) setColumnInView(rest.reduce((a, b) => (Math.abs(fromEdge(b)) < Math.abs(fromEdge(a)) ? b : a), first).dataset.columnId ?? null);
  };
  const jump = () => {
    const el = columnEls().find((c) => c.dataset.columnId === jumpTo.current);
    if (el && root.current) root.current.scrollLeft += fromEdge(el);
    jumpTo.current = null;
  };
  useLayoutEffect(() => {
    if (jumpTo.current) jump();
  });
  /** A collapsed column opens first: a strip shows no cards. */
  const goToColumn = (id: string) => {
    jumpTo.current = id;
    if (collapsed.has(id)) useCollapsedColumns.getState().setCollapsed(boardId, id, false);
    else jump();
  };

  const byColumn = new Map<string, BoardCard[]>(board.columns.map((c) => [c.id, []]));
  for (const c of cards) byColumn.get(c.column)?.push(c);
  const allByColumn = new Map<string, BoardCard[]>(board.columns.map((c) => [c.id, []]));
  for (const c of board.cards) allByColumn.get(c.column)?.push(c);
  const columnName = (id: string) => board.columns.find((c) => c.id === id)?.name ?? '';

  const setCollapsed = (col: BoardColumn, value: boolean) => {
    useCollapsedColumns.getState().setCollapsed(boardId, col.id, value);
    // Focus stays on the column: its Expand button, or its Collapse button once it is back.
    focusAfter.current = value ? expandSelector(col.id) : `[data-column-collapse="${CSS.escape(col.id)}"]`;
    announce(value ? `Collapsed ${col.name}.` : `Expanded ${col.name}.`);
    if (value) trackBoardColumnCollapsed(columnRole(board, col.id), allByColumn.get(col.id)?.length ?? 0);
  };

  /** The card after `card` in its column (or before it, or the column's New card button, on a turned phone the one in its header): what gets the focus when it goes. */
  const neighbourSelector = (card: BoardCard) => {
    const shown = byColumn.get(card.column) ?? [];
    const i = shown.indexOf(card);
    const next = shown[i + 1] ?? shown[i - 1];
    return next ? cardSelector(next.id) : `[data-new-card${turned ? '-header' : ''}="${CSS.escape(card.column)}"]`;
  };

  const move = async (card: BoardCard, column: string, index: number | undefined, viaKeyboard = false) => {
    // A card moved into a collapsed column is not shown: focus that column's strip instead.
    const into = collapsed.has(column);
    // By touch the board stays where it is, to go on with the next card: focus its neighbour, not the card in its new column.
    focusInPlace.current = viaKeyboard && touch && column !== card.column;
    if (focusInPlace.current) focusAfter.current = neighbourSelector(card);
    else if (viaKeyboard) focusAfter.current = into ? expandSelector(column) : cardSelector(card.id);
    const res = await apply([{ op: 'move_card', cardId: card.id, column, ...(index !== undefined ? { index } : {}) }]);
    if (res) announce(`Moved ${card.title} to ${columnName(column)}${index !== undefined ? `, position ${index + 1}` : ''}.${into ? ' The column is collapsed.' : ''}`);
  };

  /** Deletes the card the tile menu asked about, once confirmed; focus goes to its neighbour (or the column's New card button). */
  const confirmDelete = (card: BoardCard) => {
    setDeleting(null);
    focusAfter.current = neighbourSelector(card);
    void apply([{ op: 'delete_card', cardId: card.id }]).then((r) => r && announce(`Deleted ${card.title}.`));
  };

  /** Alt+arrows on a card: left / right to the next column (at the bottom), up / down within the column. */
  const onCardKey = (e: KeyboardEvent, card: BoardCard) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || searching || pendingIds.has(card.id)) return;
    const ci = board.columns.findIndex((c) => c.id === card.column);
    const list = allByColumn.get(card.column) ?? [];
    const i = list.indexOf(card);
    if (e.key === 'ArrowLeft' && ci > 0) void move(card, board.columns[ci - 1]!.id, undefined, true);
    else if (e.key === 'ArrowRight' && ci < board.columns.length - 1) void move(card, board.columns[ci + 1]!.id, undefined, true);
    else if (e.key === 'ArrowUp' && i > 0) void move(card, card.column, i - 1, true);
    else if (e.key === 'ArrowDown' && i < list.length - 1) void move(card, card.column, i + 1, true);
    else return;
    e.preventDefault();
  };

  const endDrag = () => {
    setDrag(null);
    setTarget(null);
    setColumnTarget(null);
  };

  const onLaneDragOver = (e: DragEvent<HTMLElement>, col: BoardColumn, colIndex: number) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (drag.kind === 'column') {
      const box = e.currentTarget.getBoundingClientRect();
      setColumnTarget(e.clientX < box.left + box.width / 2 ? colIndex : colIndex + 1);
      return;
    }
    // A collapsed column shows no cards: a card dropped on its strip goes to the bottom (index -1 here).
    if (collapsed.has(col.id)) {
      setTarget((t) => (t && t.column === col.id ? t : { column: col.id, index: -1 }));
      return;
    }
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-card-id]')].filter((el) => el.dataset.cardId !== drag.id);
    const index = dropIndex(
      e.clientY,
      items.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, height: r.height };
      }),
    );
    setTarget((t) => (t && t.column === col.id && t.index === index ? t : { column: col.id, index }));
  };

  const onLaneDrop = (e: DragEvent<HTMLElement>, col: BoardColumn) => {
    e.preventDefault();
    const d = drag;
    const t = target;
    const ct = columnTarget;
    endDrag();
    if (!d) return;
    if (d.kind === 'column') {
      const from = board.columns.findIndex((c) => c.id === d.id);
      if (ct === null || from < 0) return;
      const to = ct > from ? ct - 1 : ct;
      if (to !== from) void apply([{ op: 'move_column', column: d.id, index: to }]).then((r) => r && announce(`Moved column ${columnName(d.id)} to position ${to + 1}.`));
      return;
    }
    const card = board.cards.find((c) => c.id === d.id);
    if (!card) return;
    const index = t?.column === col.id && t.index >= 0 ? t.index : undefined;
    // Dropped where it already was (the index counts the other cards): nothing to save.
    const current = allByColumn.get(col.id) ?? [];
    if (card.column === col.id && (index ?? current.length - 1) === current.indexOf(card)) return;
    void move(card, col.id, index);
  };

  return (
    <>
    {phone && (
      <ColumnNames
        columns={board.columns.map((c) => ({ id: c.id, name: c.name, color: c.color, count: (searching ? byColumn : allByColumn).get(c.id)?.length ?? 0 }))}
        current={board.columns.find((c) => c.id === columnInView)?.id ?? board.columns[0]?.id}
        onPick={goToColumn}
      />
    )}
    <div ref={root} onScroll={onBoardScroll} className="relative flex-1 min-h-0 min-w-0 overflow-x-auto overflow-y-hidden phone:snap-x phone:snap-mandatory phone:motion-safe:scroll-smooth">
      <ol aria-label="Columns" className="list-none m-0 p-0 h-full flex gap-3 items-stretch">
        {board.columns.map((col, ci) => {
          const list = byColumn.get(col.id) ?? [];
          const total = allByColumn.get(col.id)?.length ?? 0;
          const dropHere = drag?.kind === 'card' && target?.column === col.id;
          const isCollapsed = collapsed.has(col.id);
          return (
            <li
              key={col.id}
              data-column-id={col.id}
              aria-label={`${col.name}, ${plural(total, 'card')}${isCollapsed ? ', collapsed' : ''}`}
              className={cn(
                'relative shrink-0 h-full min-h-0 flex flex-col rounded-xl border border-transparent',
                // On a phone the next column shows by 28px, so it is seen that there is one. Turned it has room for the whole of it.
                isCollapsed ? 'w-10 touch:w-12' : 'w-[280px] phone:w-[calc(100%-40px)] turned:w-[280px]',
                'phone:snap-start',
                dropHere && 'border-accent/60',
                drag?.kind === 'column' && drag.id === col.id && 'opacity-50',
              )}
              style={laneStyle(col.color)}
              onDragOver={(e) => onLaneDragOver(e, col, ci)}
              onDrop={(e) => onLaneDrop(e, col)}
            >
              {drag?.kind === 'column' && columnTarget === ci && <span aria-hidden="true" className="absolute -left-[7px] top-0 bottom-0 w-[2px] rounded bg-accent" />}
              {drag?.kind === 'column' && columnTarget === ci + 1 && ci === board.columns.length - 1 && (
                <span aria-hidden="true" className="absolute -right-[7px] top-0 bottom-0 w-[2px] rounded bg-accent" />
              )}
              <ColumnHeader
                board={board}
                column={col}
                index={ci}
                count={total}
                matches={searching ? list.length : null}
                collapsed={isCollapsed}
                onCollapsedChange={(value) => setCollapsed(col, value)}
                apply={apply}
                announce={announce}
                onAdd={() => {
                  if (isCollapsed) setCollapsed(col, false);
                  setAdding(col.id);
                }}
                draggable={!searching && !touch}
                onDragStart={(e) => {
                  e.dataTransfer.setData(COLUMN_TYPE, col.id);
                  e.dataTransfer.effectAllowed = 'move';
                  setDrag({ kind: 'column', id: col.id });
                }}
                onDragEnd={endDrag}
              />
              {!isCollapsed && (
                <>
                  <ol aria-label={`${col.name} cards`} className="relative list-none m-0 px-2 pb-2 flex-1 min-h-[40px] overflow-y-auto flex flex-col gap-2">
                    {list.map((card, i) => (
                      <li key={card.id} data-card-id={card.id} className="relative" aria-busy={pendingIds.has(card.id) || undefined}>
                        {dropHere && target.index === i && drag.id !== card.id && <DropLine />}
                        <CardTile
                          board={board}
                          card={card}
                          column={col}
                          selected={selectedCardId === card.id}
                          dragging={drag?.kind === 'card' && drag.id === card.id}
                          draggable={!searching && !touch && !pendingIds.has(card.id)}
                          touch={touch}
                          pending={pendingIds.has(card.id)}
                          agents={agents}
                          // Triage on: the Next chip only on a card triaged ready (main never names another).
                          next={col.id === queue && nextCardId === card.id && triageLetsStart(approvals, card.id, triageOn)}
                          triage={!!approvals && col.id === queue ? triageStateOf(approvals[card.id], triageOn) : undefined}
                          nextStarts={nextStarts}
                          nextHolding={nextHolding}
                          notApproved={!!approvals && col.id === queue && approvals[card.id]?.state !== 'approved' ? (approvals[card.id]?.state === 'changed' ? 'changed' : 'none') : null}
                          noCriteria={col.id === queue && acceptanceCriteria(card.body).length === 0}
                          onOpen={() => onOpenCard(card.id)}
                          onKeyDown={(e) => onCardKey(e, card)}
                          onDragStart={(e) => {
                            e.dataTransfer.setData(CARD_TYPE, card.id);
                            e.dataTransfer.effectAllowed = 'move';
                            setDrag({ kind: 'card', id: card.id });
                          }}
                          onDragEnd={endDrag}
                          menu={cardMenu(board, card, (allByColumn.get(col.id) ?? []).indexOf(card), allByColumn.get(col.id)?.length ?? 0, { searching, touch }, {
                            open: () => onOpenCard(card.id),
                            move: (column, index) => void move(card, column, index, true),
                            remove: () => setDeleting(card),
                            ...(onApprove && toApprove.has(card.id) ? { approve: () => void onApprove(card.id).then((ok) => ok && announce(`Approved ${card.title}.`)) } : {}),
                          })}
                        />
                      </li>
                    ))}
                    {dropHere && target.index >= list.filter((c) => c.id !== drag.id).length && (
                      <li aria-hidden="true" className="relative h-1">
                        <DropLine />
                      </li>
                    )}
                    {list.length === 0 && !dropHere && (
                      <li className="text-[12px] text-ink-4 px-1 py-2">
                        {searching && total ? 'No matching cards' : col.id === queue ? <span className="text-ink-3">Move a card here to approve it for an agent.</span> : 'No cards'}
                      </li>
                    )}
                  </ol>
                  <div className="px-2 pb-2 shrink-0">
                    {adding === col.id ? (
                      <NewCardInput
                        columnName={col.name}
                        onCancel={() => setAdding(null)}
                        onCreate={async (title, again) => {
                          const res = await apply([{ op: 'add_card', title, column: col.id }]);
                          if (res) announce(`Added ${title} to ${col.name}.`);
                          if (!again) setAdding(null);
                          return res !== null;
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        data-new-card={col.id}
                        onClick={() => setAdding(col.id)}
                        className="w-full h-8 touch:min-h-11 flex turned:hidden items-center gap-1.5 px-2 rounded-md text-[12.5px] text-ink-3 hover:bg-raised hover:text-ink-2"
                      >
                        <Icon name="plus" size={14} />
                        New card<span className="sr-only"> in {col.name}</span>
                      </button>
                    )}
                    {planTriage && col.id === planColumnId && <StartTriageButton triage={planTriage} column={col} count={total} touch={touch} />}
                  </div>
                </>
              )}
            </li>
          );
        })}
        <li className="shrink-0 w-[240px] phone:snap-end">
          {newColumn !== null ? (
            <form
              className="flex flex-col gap-2 p-2 rounded-xl border border-line-2 bg-panel"
              onSubmit={(e) => {
                e.preventDefault();
                const name = newColumn.trim();
                if (!name) return;
                void apply([{ op: 'add_column', name }]).then((r) => {
                  if (!r) return;
                  announce(`Added column ${name}.`);
                  setNewColumn(null);
                });
              }}
            >
              <label className="text-[11.5px] text-ink-3" htmlFor="board-new-column">
                Column name
              </label>
              <input
                id="board-new-column"
                autoFocus
                value={newColumn}
                maxLength={100}
                onChange={(e) => setNewColumn(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setNewColumn(null);
                  }
                }}
                className="h-8 touch:min-h-11 px-2 rounded-md border border-line-3 bg-card text-[13px] text-ink outline-none focus:border-accent"
              />
              <div className="flex gap-2">
                <Button size={28} variant="primary" type="submit" disabled={!newColumn.trim()}>
                  Add column
                </Button>
                <Button size={28} variant="ghost" onClick={() => setNewColumn(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setNewColumn('')}
              className="h-9 touch:min-h-11 w-full flex items-center gap-1.5 px-3 rounded-xl border border-dashed border-line-3 text-[12.5px] text-ink-3 hover:text-ink-2 hover:border-line-hover"
            >
              <Icon name="plus" size={14} />
              Add column
            </button>
          )}
        </li>
      </ol>
      {deleting && <DeleteCardDialog title={deleting.title} onCancel={() => setDeleting(null)} onConfirm={() => confirmDelete(deleting)} />}
    </div>
    </>
  );
}

/** The row above a phone's board: every column by name with its count (its matches while searching). A tap goes to it. Turned, the cards need its height more. */
function ColumnNames({ columns, current, onPick }: { columns: Array<{ id: string; name: string; color: BoardColumn['color']; count: number }>; current: string | undefined; onPick: (id: string) => void }) {
  const row = useRef<HTMLElement>(null);
  // Only its own box scrolls: `scrollIntoView` could move the page too.
  useLayoutEffect(() => {
    const box = row.current;
    const picked = box?.querySelector('[aria-current]');
    if (!box || !picked) return;
    const b = box.getBoundingClientRect();
    const p = picked.getBoundingClientRect();
    box.scrollLeft += p.left + p.width / 2 - (b.left + b.width / 2);
  }, [current]);
  return (
    <nav ref={row} aria-label="Go to column" className="relative shrink-0 -mx-2 -mt-2 mb-1 px-2 flex turned:hidden overflow-x-auto motion-safe:scroll-smooth [scrollbar-width:none]">
      {columns.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-current={c.id === current ? 'true' : undefined}
          onClick={() => onPick(c.id)}
          className={cn('shrink-0 h-11 px-2.5 flex items-center gap-1.5 border-0 border-b-2 bg-transparent text-[12.5px]', c.id === current ? 'border-accent text-ink font-semibold' : 'border-transparent text-ink-3')}
        >
          <span className="max-w-[160px] truncate">{c.name}</span>
          <span className="min-w-[20px] h-5 px-1 rounded-[5px] border text-[11px] leading-[18px] text-center font-normal" style={chipStyle(c.color)}>
            {c.count}
            <span className="sr-only"> {c.count === 1 ? 'card' : 'cards'}</span>
          </span>
        </button>
      ))}
    </nav>
  );
}

const cardSelector = (id: string) => `[data-card-open="${CSS.escape(id)}"]`;
const expandSelector = (columnId: string) => `[data-column-expand="${CSS.escape(columnId)}"]`;

/** A column's role, for telemetry only (never its name). */
function columnRole(board: KanbanBoard, columnId: string): 'queue' | 'in_progress' | 'in_review' | 'done' | 'none' {
  const r = resolveRoles(board);
  if (r.queue === columnId) return 'queue';
  if (r.inProgress === columnId) return 'in_progress';
  if (r.inReview === columnId) return 'in_review';
  return r.done.includes(columnId) ? 'done' : 'none';
}

/**
 * A right-click binding that ignores events from React portals below the element (its `···` menu, a
 * dialog): React bubbles them through the component tree, but they are not on the card or header.
 */
function inDom(b: ContextMenuBinding): ContextMenuBinding {
  return {
    onContextMenu: (e) => {
      if (e.currentTarget.contains(e.target as Node)) b.onContextMenu(e);
    },
    onKeyDown: (e) => {
      if (e.currentTarget.contains(e.target as Node)) b.onKeyDown(e);
    },
  };
}

function DropLine() {
  return <span aria-hidden="true" className="absolute -top-[5px] left-0 right-0 h-[2px] rounded bg-accent" />;
}

/** `index` is the card's place among all the column's cards (not only the ones a search shows). */
function cardMenu(
  board: KanbanBoard,
  card: BoardCard,
  index: number,
  count: number,
  { searching, touch }: { searching: boolean; touch: boolean },
  act: { open: () => void; move: (column: string, index?: number) => void; remove: () => void; /** Only for a queue card without a valid approval. */ approve?: () => void },
): MenuItem[] {
  return [
    { id: 'open', label: 'Open', onSelect: act.open },
    ...(act.approve ? [{ id: 'approve', label: 'Approve', icon: 'check' as const, onSelect: act.approve }] : []),
    ...(index > 0 && !searching ? [{ id: 'up', label: 'Move up', ...(touch ? {} : { hint: 'Alt+↑' }), onSelect: () => act.move(card.column, index - 1) }] : []),
    ...(index < count - 1 && !searching ? [{ id: 'down', label: 'Move down', ...(touch ? {} : { hint: 'Alt+↓' }), onSelect: () => act.move(card.column, index + 1) }] : []),
    ...board.columns.filter((c) => c.id !== card.column).map((c) => ({ id: `to-${c.id}`, label: `Move to ${c.name}`, onSelect: () => act.move(c.id) })),
    { id: 'delete', label: 'Delete card', icon: 'trash' as const, danger: true, onSelect: act.remove },
  ];
}

/** Under the plan column's New card: start triage of its cards, or open the one already live. */
function StartTriageButton({ triage, column, count, touch }: { triage: PlanTriage; column: BoardColumn; count: number; touch: boolean }) {
  const why = triage.live ? undefined : count === 0 ? `No cards in ${column.name} to triage.` : (triage.blocked ?? (triage.starting ? 'Starting the triage agent…' : undefined));
  return (
    <>
    <button
      type="button"
      data-start-triage={column.id}
      disabled={why !== undefined}
      title={why ?? (triage.live ? 'Open the triage conversation in the Agent panel' : `An agent reads the cards in ${column.name}, sharpens them and says which need you. You still approve each one.`)}
      onClick={triage.onClick}
      className="w-full h-8 touch:min-h-11 flex items-center gap-1.5 px-2 rounded-md text-[12.5px] text-ink-3 hover:bg-raised hover:text-ink-2 disabled:text-ink-4 disabled:hover:bg-transparent disabled:cursor-default"
    >
      <Icon name="agents" size={14} />
      {triage.live ? (
        'Triaging…'
      ) : (
        <>
          Start triage{' '}
          <span className="sr-only">of {plural(count, 'card')} in {column.name}</span>
        </>
      )}
    </button>
    {/* No hover to read why it is off. */}
    {touch && why && <p className="m-0 px-2 pb-1 text-[11.5px] text-ink-3">{why}</p>}
    </>
  );
}

interface CardTileProps {
  board: KanbanBoard;
  card: BoardCard;
  column: BoardColumn;
  selected: boolean;
  dragging: boolean;
  draggable: boolean;
  /** The pointer is a finger: a tap on a chip explains it instead of opening the card. */
  touch: boolean;
  /** Being saved: shown, but opened and moved only once main has answered. */
  pending: boolean;
  agents: Record<string, AgentSummary | undefined>;
  /** In the queue without a person's valid approval: never approved (`none`) or changed since. */
  notApproved: 'none' | 'changed' | null;
  /** In the queue with no acceptance criteria in its description: the reviewer has nothing to judge against. */
  noCriteria?: boolean;
  /** Autopilot starts this card first (ADR 0039). */
  next?: boolean;
  /** ...and nothing but a slot or the plan holds it (the "Starts next" tip is true then). */
  nextStarts?: boolean;
  /** Why Autopilot holds right now (`paused` while paused everywhere), for the Next chip's tooltip. */
  nextHolding?: AutopilotHoldReason | undefined;
  /** Triage of an approved queue card (ADR 0057): `pending` shows Triaging, `needs_person` shows Needs you. */
  triage?: 'pending' | 'ready' | 'needs_person' | undefined;
  menu: MenuItem[];
  onOpen: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}

function CardTile({ board, card, column, selected, dragging, draggable, touch, pending, agents, notApproved, noCriteria = false, next = false, nextStarts = false, nextHolding, triage, menu, onOpen, onKeyDown, onDragStart, onDragEnd }: CardTileProps) {
  const chips = cardChips(board, card);
  const blocked = isBlocked(board, card);
  const done = new Set(resolveRoles(board).done);
  // What it still waits for: the blockers outside the done columns, by title and column.
  const waitingFor = blocked
    ? blockersOf(board, card)
        .filter((c) => !done.has(c.column))
        .map((c) => ({ title: c.title, column: board.columns.find((x) => x.id === c.column)?.name }))
    : [];
  const linked = card.agents.map((id) => agents[id]).filter((a): a is AgentSummary => !!a);
  const designs = card.designs?.length ?? 0;
  const tileRef = useRef<HTMLDivElement>(null);
  const blockedRef = useRef<HTMLLIElement>(null);
  const notApprovedRef = useRef<HTMLLIElement>(null);
  const nextRef = useRef<HTMLLIElement>(null);
  // Right click on the card, or the Menu key / Shift+F10 on its title: the same items as its `···` menu.
  // Not while it is being saved (no `···` menu then either).
  const contextMenu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('board_card', via) });
  const cm = pending ? undefined : inDom(contextMenu.bind());
  return (
    <>
      {/* The first card on screen teaches the rest: open it to hand it to an agent. */}
      <OnceTip id="board.start-agent" byTouch="Open a card and tap Start an agent: the agent gets the card as its task and keeps it up to date on the board. The ··· menu of a card moves it to another column." anchorRef={tileRef} when={!selected && !dragging} placement="right" title="Hand a card to an agent">
        Open a card and click Start an agent: the agent gets the card as its task and keeps it up to date on the board.
        Drag cards between columns yourself any time.
      </OnceTip>
      <div
        ref={tileRef}
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onContextMenu={cm?.onContextMenu}
        className={cn(
          'group relative rounded-lg border px-3 py-2.5 flex flex-col gap-2 cursor-pointer',
          selected ? 'border-accent' : contextMenu.open ? 'border-line-hover' : 'border-line-2 hover:border-line-hover',
          dragging && 'opacity-40',
          pending && 'opacity-70 cursor-progress',
        )}
        style={cardStyle(column.color)}
        onClick={(e) => {
          // The menu and its items handle their own clicks (the items are in a portal: React bubbles them here).
          if (pending || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest(touch ? '[data-card-menu],[data-chip]' : '[data-card-menu]')) return;
          onOpen();
        }}
      >
        <div className="flex items-start gap-2">
          <Icon name="file" size={14} className="mt-[3px] text-ink-3 shrink-0" />
          <button
            type="button"
            data-card-open={card.id}
            onClick={(e) => {
              e.stopPropagation();
              if (!pending) onOpen();
            }}
            aria-disabled={pending || undefined}
            aria-haspopup={pending ? undefined : 'menu'}
            onKeyDown={(e) => {
              cm?.onKeyDown(e);
              onKeyDown(e);
            }}
            aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
            aria-current={selected ? 'true' : undefined}
            className="flex-1 min-w-0 text-left text-[13px] font-semibold text-ink leading-[1.4] break-words outline-none focus-visible:underline"
          >
            {card.title}
          </button>
          {!pending && <span data-card-menu className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100 -mr-1 -mt-0.5 touch:-mr-3 touch:-mt-2.5 touch:-mb-2">
            <Menu
              label={`Actions for ${card.title}`}
              align="end"
              portal
              trigger={<Icon name="more" size={14} />}
              triggerClassName="h-6 w-6 touch:justify-center touch:border-transparent rounded-md text-ink-3 hover:bg-raised hover:text-ink"
              items={menu}
            />
          </span>}
        </div>
        {(blocked || notApproved || noCriteria || next || triage === 'pending' || triage === 'needs_person') && (
          <ul aria-label="Status" className="list-none m-0 p-0 flex flex-wrap gap-1 touch:gap-2">
            {next && (
              <li ref={nextRef} data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={[nextChipTip(nextHolding)]} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span
                    tabIndex={0}
                    className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-accent/40 bg-accent/15 text-accent text-[11px] leading-[18px] inline-flex items-center gap-1 max-w-full truncate')}
                  >
                    Next<span className="sr-only"> for Autopilot</span>
                  </span>
                </Tooltip>
              </li>
            )}
            {blocked && (
              <li ref={blockedRef} data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={blockedTip(waitingFor)} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span
                    tabIndex={0}
                    className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-bad-line bg-bad-bg text-bad text-[11px] leading-[18px] inline-flex items-center gap-1 max-w-full truncate')}
                  >
                    <Icon name="alert-circle" size={11} />
                    Blocked
                  </span>
                </Tooltip>
              </li>
            )}
            {triage === 'needs_person' && (
              <li data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={[NEEDS_YOU_CHIP_TIP.body]} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span tabIndex={0} className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-warn-line bg-warn-bg text-warn text-[11px] leading-[18px] max-w-full truncate')}>
                    Needs you<span className="sr-only"> after triage</span>
                  </span>
                </Tooltip>
              </li>
            )}
            {triage === 'pending' && (
              <li data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={[TRIAGING_CHIP_TIP.body]} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span tabIndex={0} className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-line-3 text-ink-2 text-[11px] leading-[18px] max-w-full truncate')}>
                    Triaging<span className="sr-only">: waits for the triage agent</span>
                  </span>
                </Tooltip>
              </li>
            )}
            {notApproved && (
              <li ref={notApprovedRef} data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={approvalTip(notApproved)} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span tabIndex={0} className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-warn-line bg-warn-bg text-warn text-[11px] leading-[18px] max-w-full truncate')}>
                    {notApproved === 'changed' ? 'Changed since approved' : 'Not approved'}
                  </span>
                </Tooltip>
              </li>
            )}
            {noCriteria && (
              <li data-chip className="flex max-w-full min-w-0">
                <Tooltip content={<TipLines lines={[...NO_CRITERIA_TIP]} />} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT}>
                  <span tabIndex={0} className={cn(TIP_TRIGGER, CHIP_TOUCH, 'h-5 px-1.5 rounded-[4px] border border-line-3 text-ink-3 text-[11px] leading-[18px] max-w-full truncate')}>
                    No criteria
                  </span>
                </Tooltip>
              </li>
            )}
          </ul>
        )}
        {/* One copy per card; the first card with the chip shows each tip, once. */}
        <OnceTip id="board.blocked" anchorRef={blockedRef} when={blocked && !dragging} placement="bottom" title={BLOCKED_TIP.title}>
          {BLOCKED_TIP.body}
        </OnceTip>
        {/* Only with Autopilot on (`next` is set only then, BoardViewer), and not while paused, untrusted or signed out. */}
        <OnceTip id="board.autopilot-next" anchorRef={nextRef} when={next && nextStarts && !dragging} placement="bottom" title={NEXT_CHIP_TIP.title}>
          {NEXT_CHIP_TIP.body}
        </OnceTip>
        <OnceTip id="board.not-approved" anchorRef={notApprovedRef} when={notApproved === 'none' && !dragging} placement="bottom" title={APPROVAL_TIPS.none.title}>
          {APPROVAL_TIPS.none.body}
        </OnceTip>
        {chips.length > 0 && (
          <ul aria-label="Properties" className="list-none m-0 p-0 flex flex-wrap gap-1 touch:gap-2">
            {chips.map((c) => {
              const look = {
                className: cn('h-5 px-1.5 rounded-[4px] border text-[11px] leading-[18px] max-w-full truncate', !c.color && 'border-line-3 text-ink-2 bg-raised', touch && CHIP_TOUCH),
                style: c.color ? chipStyle(c.color) : undefined,
              };
              const text = (
                <>
                  <span className="sr-only">{c.title.slice(0, c.title.length - c.label.length)}</span>
                  {c.label}
                </>
              );
              // A finger has no hover for the title ("Priority: P1"): a tap shows it.
              return touch ? (
                <li key={c.key} data-chip className="flex max-w-full min-w-0">
                  <Tooltip content={c.title} placement="bottom-start" portal showOnTap anchorClassName={CHIP_HIT} className="whitespace-normal! w-max max-w-[280px] break-words">
                    <span {...look}>{text}</span>
                  </Tooltip>
                </li>
              ) : (
                <li key={c.key} title={c.title} {...look}>
                  {text}
                </li>
              );
            })}
          </ul>
        )}
        {(card.comments.length > 0 || card.agents.length > 0 || designs > 0) && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-ink-3 min-w-0">
            {designs > 0 && (
              // Linked designs (kanban-boards.md › Designs): an icon and the count.
              <span className="inline-flex items-center gap-1 shrink-0" title={plural(designs, 'linked design')}>
                <Icon name="image" size={12} />
                <span aria-hidden="true">{designs}</span>
                <span className="sr-only">{plural(designs, 'linked design')}</span>
              </span>
            )}
            {card.comments.length > 0 && <span>{plural(card.comments.length, 'comment')}</span>}
            {linked.slice(-2).map((a, i, shown) => {
              const state = cardAgentState(a);
              return (
                <span key={a.id} className="inline-flex items-center gap-1 min-w-0 max-w-full">
                  <StatusDot color={state.color} size={6} />
                  {/* The newest agent's state in words; an older one keeps its dot and hover title. */}
                  {i === shown.length - 1 && <AgentStateText state={state} />}
                  <span className="truncate max-w-[120px]" title={`${a.title}: ${state.label}`}>
                    {a.title}
                  </span>
                </span>
              );
            })}
            {card.agents.length > linked.length && linked.length === 0 && <span>{plural(card.agents.length, 'agent')} (archived)</span>}
          </div>
        )}
      </div>
      {/* Outside the tile: a click in the menu must not reach the tile's click (which opens the card). */}
      {!pending && contextMenu.menu(menu, `Actions for ${card.title}`)}
    </>
  );
}

function NewCardInput({ columnName, onCreate, onCancel }: { columnName: string; onCreate: (title: string, again: boolean) => Promise<boolean>; onCancel: () => void }) {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (again: boolean) => {
    const t = title.trim();
    if (!t || busy) return;
    setBusy(true);
    const ok = await onCreate(t, again);
    setBusy(false);
    if (ok) setTitle('');
  };
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(true);
      }}
    >
      <label className="sr-only" htmlFor={`new-card-${columnName}`}>
        Title of the new card in {columnName}
      </label>
      <textarea
        id={`new-card-${columnName}`}
        autoFocus
        rows={2}
        value={title}
        maxLength={500}
        placeholder="Title"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            void submit(true);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
        className="w-full resize-none rounded-md border border-line-3 bg-card px-2 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
      />
      <div className="flex gap-2">
        <Button size={28} variant="primary" type="submit" disabled={!title.trim() || busy}>
          Add card
        </Button>
        <Button size={28} variant="ghost" onClick={onCancel}>
          Done
        </Button>
      </div>
    </form>
  );
}

interface ColumnHeaderProps {
  board: KanbanBoard;
  column: BoardColumn;
  index: number;
  count: number;
  /** While searching: how many of its cards match (shown on a collapsed strip); null otherwise. */
  matches: number | null;
  /** Shown as a narrow strip (kanban-boards.md › Collapsing columns). */
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  draggable: boolean;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  announce: (message: string) => void;
  onAdd: () => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
}

function ColumnHeader({ board, column, index, count, matches, collapsed, onCollapsedChange, draggable, apply, announce, onAdd, onDragStart, onDragEnd }: ColumnHeaderProps) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(column.name);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (!renaming) setName(column.name);
  }, [column.name, renaming]);
  const commit = () => {
    setRenaming(false);
    const n = name.trim();
    if (n && n !== column.name) void apply([{ op: 'update_column', column: column.id, name: n }]);
    else setName(column.name);
  };
  const last = board.columns.length - 1;
  const items: MenuItem[] = [
    collapsed
      ? { id: 'expand', label: 'Expand', icon: 'chevron-right', onSelect: () => onCollapsedChange(false) }
      : { id: 'collapse', label: 'Collapse', icon: 'chevron-left', onSelect: () => onCollapsedChange(true) },
    ...(collapsed ? [] : [{ id: 'rename', label: 'Rename', icon: 'pencil' as const, onSelect: () => setRenaming(true) }]),
    { id: 'add', label: 'New card', icon: 'plus', onSelect: onAdd },
    ...(index > 0 ? [{ id: 'left', label: 'Move left', onSelect: () => void apply([{ op: 'move_column', column: column.id, index: index - 1 }]).then((r) => r && announce(`Moved column ${column.name} left.`)) }] : []),
    ...(index < last ? [{ id: 'right', label: 'Move right', onSelect: () => void apply([{ op: 'move_column', column: column.id, index: index + 1 }]).then((r) => r && announce(`Moved column ${column.name} right.`)) }] : []),
    ...BOARD_COLORS.map((c) => ({ id: `color-${c}`, label: `${COLOR_LABEL[c]}`, checked: column.color === c, onSelect: () => void apply([{ op: 'update_column', column: column.id, color: c }]) })),
    ...(board.columns.length > 1 ? [{ id: 'delete', label: 'Delete column', icon: 'trash' as const, danger: true, onSelect: () => setDeleting(true) }] : []),
  ];
  // Right click on the header (or the Menu key / Shift+F10 on one of its buttons): the same items as its `···` menu.
  const contextMenu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('board_column', via) });
  const cm = renaming ? undefined : inDom(contextMenu.bind());
  const contextMenuEl = contextMenu.menu(items, `Column ${column.name} actions`);
  const menu = <Menu label={`Column ${column.name} actions`} align={collapsed ? 'start' : 'end'} portal trigger={<Icon name="more" size={14} />} triggerClassName="h-6 w-6 touch:justify-center touch:border-transparent rounded-md text-ink-3 hover:bg-raised hover:text-ink" items={items} />;
  const deleteDialog = deleting && <DeleteColumnDialog board={board} column={column} count={count} apply={apply} announce={announce} onClose={() => setDeleting(false)} />;
  if (collapsed) {
    return (
      <>
      <div draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd} {...cm} className="flex-1 min-h-0 flex flex-col items-center gap-2 py-2 cursor-grab active:cursor-grabbing">
        <button
          type="button"
          data-column-expand={column.id}
          aria-label={`Expand ${column.name}`}
          aria-expanded={false}
          title="Expand"
          onClick={() => onCollapsedChange(false)}
          className="h-6 w-6 touch:min-h-11 touch:min-w-11 grid place-items-center rounded-md text-ink-3 hover:bg-raised hover:text-ink"
        >
          <Icon name="chevron-right" size={14} />
        </button>
        <span className="text-[12px] text-ink-3" aria-hidden="true">
          {count}
        </span>
        {matches !== null && matches > 0 && (
          <span
            data-testid="column-matches"
            className="min-w-[20px] h-5 px-1 rounded-[4px] border border-accent/40 bg-accent/15 text-accent text-[11px] leading-[18px] text-center"
            title={`${matches} ${matches === 1 ? 'card matches' : 'cards match'} the search`}
          >
            {matches}
            <span className="sr-only"> {matches === 1 ? 'card matches' : 'cards match'} the search</span>
          </span>
        )}
        <h3 className="m-0 min-h-0 flex-1 overflow-hidden">
          <span className="block max-h-full truncate rounded-[5px] border py-1.5 text-[12px] leading-[20px] font-semibold [writing-mode:vertical-rl]" style={chipStyle(column.color)}>
            {column.name}
          </span>
        </h3>
        {menu}
        {deleteDialog}
      </div>
      {contextMenuEl}
      </>
    );
  }
  return (
    <>
    <div draggable={draggable && !renaming} onDragStart={onDragStart} onDragEnd={onDragEnd} {...cm} className="flex items-center gap-1.5 touch:gap-0 px-2 pt-2 touch:pt-0 touch:pr-0.5 pb-1.5 touch:pb-0 shrink-0 cursor-grab active:cursor-grabbing">
      {renaming ? (
        <input
          autoFocus
          aria-label={`Rename column ${column.name}`}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape') {
              e.stopPropagation();
              setName(column.name);
              setRenaming(false);
            }
          }}
          className="h-7 flex-1 min-w-0 px-2 rounded-md border border-accent bg-card text-[12.5px] font-semibold text-ink outline-none"
        />
      ) : (
        <h3 className="m-0 min-w-0 flex items-center gap-1.5">
          <span className="truncate rounded-[5px] border px-1.5 text-[12px] leading-[20px] font-semibold" style={chipStyle(column.color)}>
            {column.name}
          </span>
          <span className="text-[12px] text-ink-3 font-normal">
            {count}
            <span className="sr-only"> {count === 1 ? 'card' : 'cards'}</span>
          </span>
        </h3>
      )}
      <span className="flex-1" />
      <button type="button" data-new-card-header={column.id} aria-label={`New card in ${column.name}`} title="New card" onClick={onAdd} className="h-6 w-6 touch:min-h-11 touch:min-w-11 grid place-items-center rounded-md text-ink-3 hover:bg-raised hover:text-ink">
        <Icon name="plus" size={14} />
      </button>
      <button
        type="button"
        data-column-collapse={column.id}
        aria-label={`Collapse ${column.name}`}
        aria-expanded={true}
        title="Collapse"
        onClick={() => onCollapsedChange(true)}
        className="h-6 w-6 touch:min-h-11 touch:min-w-11 grid place-items-center rounded-md text-ink-3 hover:bg-raised hover:text-ink"
      >
        <Icon name="chevron-left" size={14} />
      </button>
      {menu}
      {deleteDialog}
    </div>
    {contextMenuEl}
    </>
  );
}

function DeleteColumnDialog({
  board,
  column,
  count,
  apply,
  announce,
  onClose,
}: {
  board: KanbanBoard;
  column: BoardColumn;
  count: number;
  apply: (ops: BoardOp[]) => Promise<BoardOpResult[] | null>;
  announce: (message: string) => void;
  onClose: () => void;
}) {
  const others = board.columns.filter((c) => c.id !== column.id);
  const [to, setTo] = useState(others[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const res = await apply([{ op: 'delete_column', column: column.id, ...(count ? { moveCardsTo: to } : {}) }]);
    setBusy(false);
    if (res) {
      announce(`Deleted column ${column.name}.`);
      onClose();
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Delete ${column.name}?`}
      width={420}
      description={count ? `Its ${plural(count, 'card')} move to another column.` : 'It has no cards.'}
      footer={
        <>
          <Button size={32} variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button size={32} variant="danger" onClick={() => void run()} disabled={busy || (count > 0 && !to)}>
            Delete column
          </Button>
        </>
      }
    >
      {count > 0 && <Select label="Move its cards to" value={to} onChange={(e) => setTo(e.target.value)} options={others.map((c) => ({ value: c.id, label: c.name }))} />}
    </Dialog>
  );
}
