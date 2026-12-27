/**
 * Focus in a narrow or zoomed window: the panels beside the session hide behind a button in its header and open over it.
 * The widths are the design's, less the 56px rail, as container queries on the screen (`@container/focus`, ../index.tsx):
 * up to 1100px (`@max-[1045px]/focus`) the Inspector, up to 760px (`@max-[705px]/focus`) the agent list too.
 * Only CSS knows which layout is on screen, so a panel's button being visible is what says that the panel can open.
 */
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button, IconButton, cn } from '@oide/ui';
import { useKeymapScope } from '../../../lib/useKeymap';

export type SidePanel = 'list' | 'inspector';

/** The DOM ids of the two asides. */
export const PANEL_ID: Record<SidePanel, string> = { list: 'focus-agent-list', inspector: 'focus-inspector' };

/** What takes the keyboard when a panel opens: the open agent's row, the selected tab. */
const FIRST: Record<SidePanel, string> = { list: '[data-agent-id][aria-current]', inspector: '[role="tab"][aria-selected="true"]' };

export interface SidePanels {
  open: SidePanel | null;
  buttons: Record<SidePanel, RefObject<HTMLButtonElement | null>>;
  /** Opens a panel over the session. Does nothing where it already shows beside it. */
  show(panel: SidePanel): void;
  /** Closes the open panel; the keyboard goes back to its button. */
  close(): void;
  /** The person went on in the session: closes the open panel and leaves the focus where it is. */
  leave(): void;
  /** Whether a panel lies over the session right now, so what the agent asks may be out of sight. */
  covers(): boolean;
}

const SidePanelsContext = createContext<SidePanels | null>(null);
export const SidePanelsProvider = SidePanelsContext.Provider;
export const useSidePanelsContext = () => use(SidePanelsContext);

const isShown = (el: HTMLElement | null) => !!el && (el.checkVisibility?.() ?? true);

export function useSidePanels(agentId: string | undefined): SidePanels {
  const [open, setOpen] = useState<SidePanel | null>(null);
  // The Inspector starts afresh per agent; the list stays open while J and K walk it.
  const [of, setOf] = useState(agentId);
  if (of !== agentId) {
    setOf(agentId);
    if (open === 'inspector') setOpen(null);
  }

  const list = useRef<HTMLButtonElement>(null);
  const inspector = useRef<HTMLButtonElement>(null);
  const buttons = useMemo(() => ({ list, inspector }), []);
  const latest = useRef(open);
  latest.current = open;

  const show = useCallback((panel: SidePanel) => isShown(buttons[panel].current) && setOpen(panel), [buttons]);
  const leave = useCallback(() => setOpen(null), []);
  // Not when the window grew meanwhile: the panel is beside the session again.
  const covers = useCallback(() => latest.current !== null && isShown(buttons[latest.current].current), [buttons]);
  // After the next commit: picking another agent in the list draws a new header, with a new button.
  const returnTo = useRef<SidePanel | null>(null);
  const close = useCallback(() => {
    returnTo.current = latest.current;
    setOpen(null);
  }, []);
  useEffect(() => {
    if (open) document.getElementById(PANEL_ID[open])?.querySelector<HTMLElement>(FIRST[open])?.focus();
    else if (returnTo.current) {
      buttons[returnTo.current].current?.focus();
      returnTo.current = null;
    }
  }, [open, buttons]);

  // Pushed when a panel opens, so on top of the screen's own Esc, which leaves Focus.
  useKeymapScope(
    'focus-panel',
    {
      'view.back': () => {
        const wasOver = covers();
        close();
        return wasOver;
      },
    },
    { enabled: open !== null },
  );

  return useMemo(() => ({ open, buttons, show, close, leave, covers }), [open, buttons, show, close, leave, covers]);
}

/** In every session header, first in its row: opens the agent list, from where Back leaves Focus. */
export function AgentListButton() {
  const panels = useSidePanelsContext();
  if (!panels) return null;
  return (
    <span className="hidden @max-[705px]/focus:flex mr-auto -ml-2">
      <Button
        ref={panels.buttons.list}
        variant="ghost"
        size={28}
        icon="chevron-left"
        aria-expanded={panels.open === 'list'}
        aria-controls={PANEL_ID.list}
        title="Show the agent list"
        onClick={() => panels.show('list')}
      >
        Agents
      </Button>
    </span>
  );
}

/** In every session header, last in its row: opens the Inspector. */
export function InspectorButton() {
  const panels = useSidePanelsContext();
  if (!panels) return null;
  return (
    <span className="hidden @max-[1045px]/focus:flex shrink-0">
      <IconButton
        ref={panels.buttons.inspector}
        icon="panel-right"
        variant="outline"
        aria-label="Inspector"
        aria-expanded={panels.open === 'inspector'}
        aria-controls={PANEL_ID.inspector}
        title="Show the inspector"
        className="!rounded-[7px]"
        onClick={() => panels.show('inspector')}
      />
    </span>
  );
}

/** The × of a panel that lies over the session; Esc does the same. The caller hides it where the panel is beside it. */
export function ClosePanelButton({ label, className }: { label: string; className: string }) {
  const panels = useSidePanelsContext();
  if (!panels) return null;
  return (
    <span className={cn('hidden shrink-0', className)}>
      <IconButton icon="close" iconSize={14} aria-label={label} title={`${label} (Esc)`} onClick={panels.close} />
    </span>
  );
}
