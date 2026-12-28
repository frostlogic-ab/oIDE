import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IconButton } from '@oide/ui';
import { TerminalTabs } from '../../components/terminal/TerminalTabs';
import { useBackStep } from '../../lib/backStep';
import { usePhone, useTouch, useTurned } from '../../lib/phone';
import { useTerminals } from '../../stores/terminals';

/** The Files terminal group (stores/terminals.ts). */
export const FILES_TERMINALS = 'files';

const MIN_H = 120;
const DEFAULT_H = 260;
const maxHeight = () => Math.max(MIN_H, Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.7));
const clamp = (h: number) => Math.round(Math.min(maxHeight(), Math.max(MIN_H, h)));

/**
 * Show or hide the Files terminal panel (header button, Ctrl+`). Showing it with no terminal open
 * opens a shell in `cwd`, as VS Code does.
 */
export function toggleFilesTerminal(cwd: string | undefined, context: string | undefined): void {
  const st = useTerminals.getState();
  const g = st.groups[FILES_TERMINALS];
  if (g?.open) st.setPanelOpen(FILES_TERMINALS, false);
  else if (!g?.order.length && cwd) st.openShell(FILES_TERMINALS, cwd, context ? { context } : undefined);
  else st.setPanelOpen(FILES_TERMINALS, true);
}

/**
 * Files › Terminal panel, under the editor: several terminals (shells, and scripts started from
 * Files › Run) with a drag handle on its top edge. Hiding it keeps the terminals running; closing
 * the last tab hides it. By touch and on a phone the handle is a bar of its own, with buttons for full height (over the
 * whole editor) and Hide. A turned phone is too low to share: there it always has the full height, with Hide beside the tabs,
 * and is `behind` the editor, still running and mounted, once that was used last (`inFront` is false).
 */
export function TerminalDock({ newCwd, newContext, inFront = true, behind = false, onUse }: {
  newCwd?: string;
  newContext?: string;
  /** On a phone: whether the terminal was used after the editor. If not, it takes no focus by itself. */
  inFront?: boolean;
  behind?: boolean;
  /** It was touched or got the focus. */
  onUse?: (() => void) | undefined;
}) {
  const g = useTerminals((s) => s.groups[FILES_TERMINALS]);
  const setPanelOpen = useTerminals((s) => s.setPanelOpen);
  const setHeight = useTerminals((s) => s.setHeight);
  const count = g?.order.length ?? 0;
  const prevCount = useRef(count);
  const drag = useRef<{ y: number; h: number } | null>(null);
  const phone = usePhone();
  const handheld = useTouch() || phone;
  const turned = useTurned();
  const [fullAsked, setFull] = useState(false);
  const open = g?.open ?? false;
  const full = open && handheld && (fullAsked || turned);
  useBackStep(open && handheld && fullAsked, () => setFull(false));

  useEffect(() => {
    if (prevCount.current > 0 && count === 0) setPanelOpen(FILES_TERMINALS, false);
    prevCount.current = count;
  }, [count, setPanelOpen]);

  // Shown again, or once a file is opened over it, it has the height it was dragged to.
  useEffect(() => {
    if (!open || !inFront) setFull(false);
  }, [open, inFront]);

  if (!g?.open) return null;
  const height = clamp(g.height ?? DEFAULT_H);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { y: e.clientY, h: full ? maxHeight() : height };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    // A tap that slips a little does not end the full height.
    if (full && Math.abs(e.clientY - drag.current.y) < 8) return;
    setFull(false);
    setHeight(FILES_TERMINALS, clamp(drag.current.h - (e.clientY - drag.current.y)));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const next = e.key === 'ArrowUp' ? height + step : e.key === 'ArrowDown' ? height - step : e.key === 'Home' ? maxHeight() : e.key === 'End' ? MIN_H : null;
    if (next === null) return;
    e.preventDefault();
    setHeight(FILES_TERMINALS, clamp(next));
  };

  const hide = () => setPanelOpen(FILES_TERMINALS, false);
  const handle = (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize the terminal panel"
      aria-valuenow={full ? maxHeight() : height}
      aria-valuemin={MIN_H}
      aria-valuemax={maxHeight()}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className={
        handheld
          ? 'flex-1 h-11 flex items-center justify-center touch-none cursor-row-resize outline-none focus-visible:bg-accent/20'
          : 'absolute -top-[3px] left-0 right-0 h-[6px] z-10 cursor-row-resize outline-none hover:bg-accent/40 focus-visible:bg-accent/60'
      }
    >
      {handheld && <span aria-hidden="true" className="w-12 h-1 rounded-full bg-line-3" />}
    </div>
  );

  return (
    // The keyboard makes the visible window lower: the dragged height gives way, the editor above keeps its share.
    <div
      className={full ? 'absolute inset-0 z-20 flex flex-col bg-chrome' : 'relative shrink-0 flex flex-col border-t border-line bg-chrome'}
      inert={behind}
      onPointerDownCapture={onUse}
      onFocusCapture={onUse}
      // Behind it keeps its size, so the program in it is not told of another one.
      style={full ? (behind ? { visibility: 'hidden', opacity: 0 } : undefined) : { height, ...(handheld ? { maxHeight: 'calc(var(--app-height) * 0.7)' } : {}) }}
    >
      {turned ? null : handheld ? (
        <div className="shrink-0 flex items-center pl-[88px] border-b border-line bg-panel">
          {handle}
          <IconButton icon={full ? 'chevron-down' : 'chevron-up'} aria-label="Full height" aria-pressed={full} onClick={() => setFull(!full)} />
          <IconButton icon="close" aria-label="Hide the terminal panel" title="Hide the terminal panel (terminals keep running)" onClick={hide} />
        </div>
      ) : (
        handle
      )}
      <TerminalTabs group={FILES_TERMINALS} label="Terminals" newCwd={newCwd} newContext={newContext} visible={!behind} autoFocus={inFront} onHide={handheld && !turned ? undefined : hide} />
    </div>
  );
}
