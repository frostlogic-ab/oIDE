import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { TipId } from '@oide/protocol';
import { TeachingTip, isInView, type TeachingTipPlacement } from '@oide/ui';
import { useTouch } from '../lib/phone';
import { useSettings } from '../stores/settings';
import { markTipSeen, releaseTip, requestTip, useTips } from '../stores/tips';
import { trackTipClosed } from '../lib/telemetry';

/** Wait this long after a tip becomes due, so it never races the paint of what it points at. */
export const TIP_DELAY_MS = 400;
/** While a modal dialog is open (or the anchor is not on screen yet), look again this often. */
export const TIP_MODAL_RETRY_MS = 1000;

export interface OnceTipProps {
  /** Which tip (`TIP_IDS` in @oide/protocol). Each id is shown once, ever. */
  id: TipId;
  /** What the tip points at. */
  anchorRef: RefObject<HTMLElement | null>;
  /** The moment the tip is about: it shows once this is true, and closes ("gone") when it turns false. */
  when?: boolean;
  placement?: TeachingTipPlacement;
  title: ReactNode;
  children: ReactNode;
  /**
   * What it says where the pointer is a finger (default: `children`), for a tip that speaks of clicking, hovering,
   * right-clicking or keys. `null`: it is only about those, and never shows by touch.
   */
  byTouch?: ReactNode;
  /** Ms to wait after `when` turns true (default `TIP_DELAY_MS`). */
  delayMs?: number;
  /** Clicking the anchor (doing what the tip teaches) closes the tip. On by default. */
  closeOnAnchorClick?: boolean;
  width?: number;
  /**
   * The anchor sits inside a modal dialog (the Spawn dialog): the tip shows over that dialog, and
   * only another modal on top of it makes it wait.
   */
  inDialog?: boolean;
}

/** A modal dialog covers the page, other than one that holds the anchor (for `inDialog` tips). */
function modalOpen(anchor: HTMLElement | null, inDialog: boolean): boolean {
  if (typeof document === 'undefined') return false;
  const modals = [...document.querySelectorAll('[aria-modal="true"]')];
  return modals.some((m) => !(inDialog && anchor && m.contains(anchor)));
}

/** The anchor is in the document and displayed (neither it nor a parent is `display: none`). */
function onScreen(el: HTMLElement | null): boolean {
  if (!el?.isConnected) return false;
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (getComputedStyle(n).display === 'none') return false;
  }
  return true;
}

/**
 * A teaching tip that appears once, ever: the first time `when` is true (after settings loaded and
 * no modal dialog is open), it points at `anchorRef`, and is remembered at once in settings
 * `ui.tipsSeen` so it never comes back, in any window or after a restart (until Settings ›
 * Appearance › Show tips again clears it: then it shows once more). It stays until closed
 * (×, Got it, Esc), the anchor is clicked, or `when` turns false. Only one tip shows at a time
 * (stores/tips.ts); later ones wait their turn. It waits while a modal dialog covers the page and
 * until its anchor is on screen (not scrolled away either) and its window has focus (with several windows open, one shows it). One tip may be mounted many times (one per Wall tile): the first
 * copy to get a turn shows it, the others never do.
 *
 * Usage: `<OnceTip id="…" anchorRef={ref} when={…} placement="top" title="…">Body</OnceTip>`.
 */
export function OnceTip({
  id,
  anchorRef,
  when: due = true,
  placement = 'top',
  title,
  children,
  byTouch = children,
  delayMs = TIP_DELAY_MS,
  closeOnAnchorClick = true,
  width,
  inDialog = false,
}: OnceTipProps) {
  const owner = useId();
  const touch = useTouch();
  const when = due && !(touch && byTouch === null);
  const seen = useSettings((s) => (s.settings ? s.settings.ui.tipsSeen.includes(id) : undefined));
  const active = useTips((s) => s.active?.id === id && s.active.owner === owner);
  // Closed in this window: never asks again, even when saving `tipsSeen` failed.
  const [done, setDone] = useState(false);
  const doneRef = useRef(false);
  // Settings › Show tips again cleared `tipsSeen` (seen → not seen): a tip closed in this window
  // may show once more. A tip whose save failed never turned "seen", so it stays closed.
  const prevSeen = useRef(seen);
  useEffect(() => {
    if (prevSeen.current === true && seen === false) {
      doneRef.current = false;
      setDone(false);
    }
    prevSeen.current = seen;
  }, [seen]);

  const close = useCallback(
    (how: 'dismissed' | 'acted' | 'gone') => {
      if (doneRef.current) return;
      doneRef.current = true;
      setDone(true);
      releaseTip(id, owner);
      trackTipClosed(id, how);
    },
    [id, owner],
  );

  // Due: ask for a turn after the delay, once no modal dialog covers the window and the anchor shows.
  const eligible = seen === false && when && !done;
  useEffect(() => {
    if (!eligible) return;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      const anchor = anchorRef.current;
      // Another window's turn: with several windows open, the focused one shows the tip and saves it.
      const unfocused = typeof document !== 'undefined' && !document.hasFocus();
      if (unfocused || modalOpen(anchor, inDialog) || !anchor || !onScreen(anchor) || !isInView(anchor)) timer = setTimeout(attempt, TIP_MODAL_RETRY_MS);
      else requestTip(id, owner);
    };
    timer = setTimeout(attempt, delayMs);
    return () => {
      clearTimeout(timer);
      // Once on screen it keeps its turn (saving `tipsSeen` makes it ineligible); before that, step aside.
      const turn = useTips.getState().active;
      if (turn?.id !== id || turn.owner !== owner) releaseTip(id, owner);
    };
  }, [eligible, id, owner, delayMs, anchorRef, inDialog]);

  // On screen: remember it at once, so it is shown once even if the app quits with it open (and
  // again when Show tips again clears `tipsSeen` while it is on screen: this showing counts).
  useEffect(() => {
    if (active && !done && seen === false) void markTipSeen(id).catch(() => undefined);
  }, [active, done, id, seen]);

  // The moment passed (the dock tab went away, the screen changed): close it.
  useEffect(() => {
    if (active && !when) close('gone');
  }, [active, when, close]);

  // Doing what the tip teaches closes it.
  const visible = active && when && !done;
  useEffect(() => {
    const el = anchorRef.current;
    if (!visible || !closeOnAnchorClick || !el) return;
    const onClick = () => close('acted');
    el.addEventListener('click', onClick, { capture: true });
    return () => el.removeEventListener('click', onClick, { capture: true });
  }, [visible, closeOnAnchorClick, anchorRef, close]);

  // The anchor stopped showing while the tip is open (a narrow status bar hides Tokens today): the moment
  // passed, like `when` turning false, so the tip never points at an empty spot in a corner.
  useEffect(() => {
    const el = anchorRef.current;
    if (!visible || !el) return;
    const check = () => {
      if (!onScreen(anchorRef.current)) close('gone');
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : undefined;
    ro?.observe(el);
    window.addEventListener('resize', check);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [visible, anchorRef, close]);

  // Unmounted while showing or waiting: free the slot for the next tip.
  useEffect(
    () => () => {
      const turn = useTips.getState().active;
      if (turn?.id === id && turn.owner === owner && !doneRef.current) {
        doneRef.current = true;
        trackTipClosed(id, 'gone');
      }
      releaseTip(id, owner);
    },
    [id, owner],
  );

  if (!visible) return null;
  return (
    <TeachingTip
      anchorRef={anchorRef}
      placement={placement}
      title={title}
      onClose={() => close('dismissed')}
      width={width}
      layer={inDialog ? 'dialog' : 'page'}
    >
      {touch ? byTouch : children}
    </TeachingTip>
  );
}
