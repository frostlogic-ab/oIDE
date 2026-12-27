import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { autopilotHoldText, boardLongWaitText, mainFixText, type AutopilotBoardStatus, type Project } from '@oide/protocol';
import { Icon, Tooltip } from '@oide/ui';
import { plural } from '../../lib/format';
import { AUTOPILOT_HOLD_TIPS } from '../../lib/badgeTips';
import { enabledBoards, useAutopilot } from '../../stores/autopilot';
import { useProjects } from '../../stores/projects';
import { navigate } from '../../stores/router';
import { useSettings } from '../../stores/settings';
import { autopilotLineFromStatus } from '../../screens/Artifacts/Board/AutopilotBar';
import { OnceTip } from '../OnceTip';

/** A project's boards with Autopilot on; `held` while main fails one of its checks (every board of it holds). */
export interface AutopilotProjectGroup {
  key: string;
  projectId?: string;
  name: string;
  boards: AutopilotBoardStatus[];
  /** The boards that hold on main (main fails per project, so normally all of them). */
  held: AutopilotBoardStatus[];
}

/** A hold a person can do something about on this board (not "nothing to start", not the global pause). */
export function holds(b: AutopilotBoardStatus): boolean {
  return !!b.holding && b.holding !== 'nothing_eligible' && b.holding !== 'paused';
}

/** Held first, then running, then by title. */
function byBoard(a: AutopilotBoardStatus, b: AutopilotBoardStatus): number {
  return Number(holds(b)) - Number(holds(a)) || Number(b.running > 0) - Number(a.running > 0) || (a.title ?? '').localeCompare(b.title ?? '');
}

/** The boards with Autopilot on, by project; held projects first, then by name. */
export function autopilotGroups(on: AutopilotBoardStatus[], projects: Pick<Project, 'id' | 'name'>[], paused: boolean): AutopilotProjectGroup[] {
  const groups = new Map<string, AutopilotProjectGroup>();
  for (const b of on) {
    const key = b.projectId ?? '';
    let g = groups.get(key);
    if (!g) {
      const name = b.projectId ? (projects.find((p) => p.id === b.projectId)?.name ?? 'A closed project') : 'No project';
      g = { key, ...(b.projectId ? { projectId: b.projectId } : {}), name, boards: [], held: [] };
      groups.set(key, g);
    }
    g.boards.push(b);
    if (!paused && b.holding === 'main_failing') g.held.push(b);
  }
  const list = [...groups.values()];
  for (const g of list) g.boards.sort(byBoard);
  return list.sort((a, b) => Number(b.held.length > 0) - Number(a.held.length > 0) || a.name.localeCompare(b.name));
}

/** "main fails Build (2 boards) · fixing (Fix main: …)" for a held project. */
function holdText(g: AutopilotProjectGroup, withBoards: boolean): string {
  const first = g.held[0]!;
  const fix = g.held.find((b) => b.mainFix)?.mainFix;
  const boards = withBoards && g.held.length > 1 ? ` (${g.held.length} boards)` : '';
  return `${autopilotHoldText('main_failing', first.mainFailing ? { mainFailing: first.mainFailing } : {})}${boards}${mainFixText(fix)}`;
}

/**
 * The status bar's collapsed line: always says which board or project it is about.
 * "Autopilot · Backlog · 1 running · 3 queued", "Autopilot · 3 boards · …",
 * "Autopilot · oide: main fails Build · fixing", "Autopilot · 2 projects holding · …", "Autopilot paused · 3 boards · 2 running".
 * Approved cards that have waited too long go before all of these, also while paused: "Autopilot · 6 approved cards on
 * Backlog have waited more than 4 hours: Autopilot is paused", for the board with the most of them ("· 1 more board").
 */
export function autopilotStatusText(on: AutopilotBoardStatus[], groups: AutopilotProjectGroup[], paused: boolean, usageCeiling?: number): string {
  const long = on.filter((b) => b.longWait).sort((a, b) => b.longWait!.cards - a.longWait!.cards);
  if (long[0]) return `Autopilot · ${boardLongWaitText(long[0], usageCeiling)}${long.length > 1 ? ` · ${plural(long.length - 1, 'more board')}` : ''}`;
  const running = on.reduce((n, b) => n + b.running, 0);
  const queued = on.reduce((n, b) => n + b.eligible, 0);
  const scope = on.length === 1 ? (on[0]!.title ?? '1 board') : `${on.length} boards`;
  if (paused) return `Autopilot paused · ${scope} · ${running} running`;
  const held = groups.filter((g) => g.held.length);
  if (held.length === 1) return `Autopilot · ${held[0]!.name}: ${holdText(held[0]!, true)}`;
  if (held.length > 1) return `Autopilot · ${held.length} projects holding · ${running} running · ${queued} queued`;
  return `Autopilot · ${scope} · ${running} running · ${queued} queued`;
}

const BAR_BTN = 'h-[22px] px-2 border-0 rounded-[5px] bg-transparent text-[11.5px] hover:bg-selected focus-visible:bg-selected';
const LINK = 'shrink-0 bg-transparent border-0 p-0 text-link hover:text-link-hover hover:underline cursor-pointer text-[12px] whitespace-nowrap touch:min-h-11 disabled:opacity-70 disabled:no-underline disabled:cursor-default';

/** What the Autopilot line says, for the status bar and the phone's Status sheet; nothing to show while `on` is empty. */
export function useAutopilotLine() {
  const boards = useAutopilot((s) => s.boards);
  const paused = useAutopilot((s) => s.paused);
  const projects = useProjects((s) => s.list);
  const usageCeiling = useSettings((s) => s.settings?.agents.autopilot.usageCeiling);
  const on = enabledBoards(boards);
  const groups = autopilotGroups(on, projects, paused);
  const held = groups.filter((g) => g.held.length);
  const needsYou = held.length > 0 || on.some((b) => b.longWait);
  return {
    on,
    groups,
    held,
    paused,
    text: autopilotStatusText(on, groups, paused, usageCeiling),
    needsYou,
    amber: paused || needsYou,
    toggle: () => void useAutopilot.getState().setPaused(!paused).catch(() => undefined),
  };
}

/**
 * Autopilot in the status bar (ADR 0039), only while a board has it on. The line names the board, the number
 * of boards, or the project whose main fails; clicking it opens a popover with every board by project, each
 * held project's hold (Check main again, Open fixer) and the global Pause / Resume. Pause also sits in the bar:
 * it stops every Autopilot start at once; agents already running keep running. On a narrow bar the line
 * truncates (full in its tooltip) while the popover trigger's chevron and Pause stay whole.
 */
export function AutopilotStatus() {
  const { on, groups, held, text, paused, amber, toggle } = useAutopilotLine();
  const pauseRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };
  // Nothing on any more (the last board switched off): no popover left open behind a vanished trigger.
  useEffect(() => {
    if (!on.length && open) setOpen(false);
  }, [on.length, open]);
  if (!on.length) return null;
  const one = held.length === 1 ? held[0]!.held[0]! : undefined;
  const title = one
    ? `${AUTOPILOT_HOLD_TIPS.main_failing({ ...(one.mainFailing ? { mainFailing: one.mainFailing } : {}), ...(one.mainUnknown ? { mainUnknown: one.mainUnknown } : {}) }).join(' ')} Click for every board.`
    : `Autopilot is on for ${plural(on.length, 'board')}${paused ? ' and paused' : ''}. Click for every board.`;
  return (
    <div role="group" aria-label="Autopilot" className="h-[22px] flex items-center gap-1 min-w-0 shrink">
      {/* The line truncates first on a narrow bar; the tooltip (hover and keyboard focus) has it in full. */}
      <Tooltip
        content={
          <>
            <span className="block">{text}</span>
            <span className="block mt-1 font-normal">{title}</span>
          </>
        }
        placement="top-end"
        portal
        className="whitespace-normal! w-max max-w-[420px]"
        disabled={open}
      >
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              setOpen(true);
            }
          }}
          className={`${BAR_BTN} px-1 flex items-center gap-1 min-w-0 ${amber ? 'text-warn' : 'text-ink-2 hover:text-ink'}`}
          data-testid="autopilot-status"
        >
          {/* A long wait ends with its reason: more room, so that shows too. */}
          <span className={`truncate ${on.some((b) => b.longWait) ? 'max-w-[680px]' : 'max-w-[420px]'}`}>{text}</span>
          <Icon name="chevron-up" size={12} className="shrink-0 opacity-70" />
        </button>
      </Tooltip>
      <button ref={pauseRef} type="button" onClick={toggle} className={`${BAR_BTN} shrink-0 text-ink-3 hover:text-ink`} aria-label={paused ? 'Resume Autopilot' : 'Pause Autopilot'} title={paused ? 'Resumes every board' : 'Pauses every board'}>
        {paused ? 'Resume' : 'Pause'}
      </button>
      {open && <AutopilotPopover triggerRef={triggerRef} on={on} groups={groups} paused={paused} onClose={close} />}
      {/* Points at Pause, so only while it reads Pause; pressing it closes the tip (`acted`) and pauses. */}
      <OnceTip id="status.autopilot" anchorRef={pauseRef} when={!paused} placement="top" title="Stop Autopilot any time">
        Pause stops every Autopilot start at once. Agents already running keep going.
      </OnceTip>
    </div>
  );
}

/** The boards with Autopilot on by project: a held project's hold (Check main again, Open fixer), then a row per board that opens it. */
export function AutopilotBoards({ groups, paused, act }: { groups: AutopilotProjectGroup[]; paused: boolean; act: (fn: () => void) => () => void }) {
  const checkingMain = useAutopilot((s) => s.checkingMain);
  const usageCeiling = useSettings((s) => s.settings?.agents.autopilot.usageCeiling);
  const triage = useSettings((s) => s.settings?.agents.autopilot.triage !== false);
  const headingId = useId();
  return (
    <>
      {groups.map((g) => {
        const sectionId = `${headingId}-${g.key || 'none'}`;
        const first = g.held[0];
        const checking = g.boards.some((b) => checkingMain[b.boardId]);
        const fixer = g.held.find((b) => b.mainFix?.agentId)?.mainFix?.agentId;
        return (
          <section key={g.key} aria-labelledby={sectionId} className="py-1 border-b border-line last:border-b-0">
            <h3 id={sectionId} className="m-0 px-3 pt-1.5 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-3 truncate">
              {g.name}
            </h3>
            {first && (
              <div className="mx-2 mb-1 px-2 py-1.5 rounded-md bg-selected" data-testid="autopilot-hold">
                <p className="m-0 text-warn whitespace-normal">{holdText(g, true)}</p>
                <div className="flex items-center gap-3 mt-1">
                  <button
                    type="button"
                    data-ap-item
                    className={LINK}
                    onClick={() => void useAutopilot.getState().checkMain(first.boardId)}
                    disabled={checking}
                    aria-busy={checking}
                    aria-label={checking ? `Checking main of ${g.name}…` : `Check main of ${g.name} again`}
                    title="Fetch main, run the failing check on it now, and start again if it passes"
                  >
                    {checking ? 'Checking main…' : 'Check main again'}
                  </button>
                  {fixer && (
                    <button type="button" data-ap-item className={LINK} onClick={act(() => navigate('focus', { agentId: fixer }))} aria-label={`Open the agent fixing main of ${g.name}`}>
                      Open fixer
                    </button>
                  )}
                </div>
                <p className="m-0 mt-1 text-[11.5px] text-ink-3 whitespace-normal">
                  {AUTOPILOT_HOLD_TIPS.main_failing({ ...(first.mainFailing ? { mainFailing: first.mainFailing } : {}), ...(first.mainUnknown ? { mainUnknown: first.mainUnknown } : {}) }).join(' ')}
                </p>
              </div>
            )}
            <ul className="m-0 p-0 list-none">
              {g.boards.map((b) => {
                const line = autopilotLineFromStatus(b, { paused, triage, ...(usageCeiling !== undefined ? { usageCeiling } : {}) });
                const long = boardLongWaitText(b, usageCeiling);
                const name = b.title ?? 'Untitled board';
                return (
                  <li key={b.boardId}>
                    <button
                      type="button"
                      data-ap-item
                      onClick={act(() => navigate('artifacts', { artifactId: b.boardId, open: true }))}
                      className="w-full flex flex-col items-start gap-0.5 px-3 py-1.5 touch:min-h-11 touch:justify-center border-0 bg-transparent text-left hover:bg-selected focus-visible:bg-selected focus-visible:outline-none"
                      aria-label={`${name}: ${line}. ${long ? `${long}. ` : ''}${b.running} running, ${b.eligible} queued. Open the board`}
                      data-testid="autopilot-board"
                    >
                      <span className="w-full flex items-center gap-2 min-w-0">
                        <span className="flex-1 min-w-0 truncate text-ink">{name}</span>
                        <span className="shrink-0 text-[11.5px] text-ink-3">
                          {b.running} running · {b.eligible} queued
                        </span>
                      </span>
                      <span className={`w-full truncate phone:whitespace-normal text-[11.5px] ${!paused && holds(b) ? 'text-warn' : 'text-ink-3'}`}>{line}</span>
                      {long && <span className="w-full text-[11.5px] text-warn whitespace-normal">{long}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/**
 * Every board with Autopilot on, by project: a held project's hold row (Check main again, Open fixer) and one
 * row per board (opens it) with its line and counts. Arrow keys, Home / End and Tab move between the controls,
 * Enter acts, Esc closes back to the status bar.
 */
function AutopilotPopover({
  triggerRef,
  on,
  groups,
  paused,
  onClose,
}: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  on: AutopilotBoardStatus[];
  groups: AutopilotProjectGroup[];
  paused: boolean;
  onClose: (refocus?: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const [pos, setPos] = useState<CSSProperties>(() => {
    const r = triggerRef.current?.getBoundingClientRect();
    return r ? { bottom: window.innerHeight - r.top + 4, right: Math.max(8, window.innerWidth - r.right) } : { bottom: 30, right: 8 };
  });
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[data-ap-item]:not([disabled])') ?? [])];

  useEffect(() => {
    items()[0]?.focus();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || triggerRef.current?.contains(t)) return;
      onClose(false);
    };
    const onResize = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) setPos({ bottom: window.innerHeight - r.top + 4, right: Math.max(8, window.innerWidth - r.right) });
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
    };
    // Once on open: focus lands on the first control.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKey = (e: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => list[(i + list.length) % list.length]?.focus();
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey)) go(at + 1);
    else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)) go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const act = (fn: () => void) => () => {
    onClose(false);
    fn();
  };
  const toggle = () => void useAutopilot.getState().setPaused(!paused).catch(() => undefined);

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={headingId}
      onKeyDown={onKey}
      style={pos}
      className="fixed z-40 w-[400px] max-w-[calc(100vw-16px)] max-h-[min(70vh,520px)] overflow-y-auto rounded-md border border-line-3 bg-card shadow-dialog text-[12.5px] text-ink"
      data-testid="autopilot-popover"
    >
      <div className="flex items-center gap-2 px-3 h-9 border-b border-line">
        <span id={headingId} className="flex-1 truncate text-ink-2">
          Autopilot {paused ? 'paused' : 'on'} for {plural(on.length, 'board')}
        </span>
        <button type="button" data-ap-item onClick={toggle} className={LINK} title={paused ? 'Resumes every board' : 'Pauses every board'}>
          {paused ? 'Resume all boards' : 'Pause all boards'}
        </button>
      </div>
      <AutopilotBoards groups={groups} paused={paused} act={act} />
    </div>,
    document.body,
  );
}
