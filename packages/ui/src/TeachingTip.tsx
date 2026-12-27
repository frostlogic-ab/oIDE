import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button.js';
import { cn } from './cn.js';
import { Icon } from './Icon.js';

/** Which side of the anchor the bubble sits on; the arrow points back at the anchor. */
export type TeachingTipPlacement = 'top' | 'bottom' | 'left' | 'right';

export interface TeachingTipProps {
  /** The element the tip points at. Read after mount; the tip renders nothing while it is null. */
  anchorRef: RefObject<HTMLElement | null>;
  placement?: TeachingTipPlacement;
  title: ReactNode;
  children: ReactNode;
  /** × , "Got it" and Esc (while focus is inside the tip). */
  onClose(): void;
  /** Text of the footer button. */
  closeText?: string;
  /** Bubble width in px. */
  width?: number;
  /**
   * `page` (default): under modal dialogs (z-40), so a dialog that opens covers the tip.
   * `dialog`: over them (z-60), for a tip that points into an open dialog.
   */
  layer?: 'page' | 'dialog';
  className?: string;
}

type Rect = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height'>;
type Size = { width: number; height: number };

export interface TeachingTipPosition {
  top: number;
  left: number;
  /** Distance of the arrow's centre from the bubble's left (top/bottom) or top (left/right) edge. */
  arrow: number;
}

/** Space between the anchor and the bubble (the arrow sits in it). */
export const TEACHING_TIP_GAP = 10;
/** The bubble keeps this far from the window edges. */
const MARGIN = 8;
/** The arrow keeps this far from the bubble's corners. */
const ARROW_INSET = 16;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Viewport position of a bubble of `bubble` size beside `anchor`, kept inside the window, with the
 * arrow offset that still points at the anchor's centre after the bubble was pushed back in.
 */
export function teachingTipPosition(
  anchor: Rect,
  bubble: Size,
  placement: TeachingTipPlacement,
  viewport: Size,
): TeachingTipPosition {
  if (placement === 'top' || placement === 'bottom') {
    const centre = anchor.left + anchor.width / 2;
    const left = clamp(
      centre - bubble.width / 2,
      MARGIN,
      Math.max(MARGIN, viewport.width - MARGIN - bubble.width),
    );
    const top =
      placement === 'top' ? anchor.top - TEACHING_TIP_GAP - bubble.height : anchor.bottom + TEACHING_TIP_GAP;
    return {
      top,
      left,
      arrow: clamp(centre - left, ARROW_INSET, Math.max(ARROW_INSET, bubble.width - ARROW_INSET)),
    };
  }
  const centre = anchor.top + anchor.height / 2;
  const top = clamp(
    centre - bubble.height / 2,
    MARGIN,
    Math.max(MARGIN, viewport.height - MARGIN - bubble.height),
  );
  const left =
    placement === 'left' ? anchor.left - TEACHING_TIP_GAP - bubble.width : anchor.right + TEACHING_TIP_GAP;
  return {
    top,
    left,
    arrow: clamp(centre - top, ARROW_INSET, Math.max(ARROW_INSET, bubble.height - ARROW_INSET)),
  };
}

/** The arrow is a rotated square on the bubble's edge facing the anchor, bordered on its outer sides. */
const ARROW_SIDE: Record<TeachingTipPlacement, string> = {
  top: 'top-full -translate-y-1/2 -translate-x-1/2 border-r border-b',
  bottom: 'bottom-full translate-y-1/2 -translate-x-1/2 border-l border-t',
  left: 'left-full -translate-x-1/2 -translate-y-1/2 border-t border-r',
  right: 'right-full translate-x-1/2 -translate-y-1/2 border-b border-l',
};

const stop = (e: SyntheticEvent) => e.stopPropagation();

const same = (a: TeachingTipPosition | null, b: TeachingTipPosition) =>
  !!a && a.top === b.top && a.left === b.left && a.arrow === b.arrow;

/**
 * A teaching tip (coach mark): a card with an arrow pointing at a part of the UI, a title, a short
 * explanation, × and "Got it". Non-modal: it never takes focus or blocks the page, and follows its
 * anchor when the window resizes or the layout shifts. Purely presentational; whether it has been
 * shown before is the caller's business (the desktop app's `OnceTip` shows each tip once).
 */
export function TeachingTip({
  anchorRef,
  placement = 'top',
  title,
  children,
  onClose,
  closeText = 'Got it',
  width = 280,
  layer = 'page',
  className,
}: TeachingTipProps) {
  const titleId = useId();
  const bodyId = useId();
  const bubble = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<TeachingTipPosition | null>(null);

  const measure = useCallback(() => {
    const a = anchorRef.current;
    const b = bubble.current;
    if (!a || !b || !a.isConnected) return;
    const next = teachingTipPosition(
      a.getBoundingClientRect(),
      { width: b.offsetWidth, height: b.offsetHeight },
      placement,
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPos((prev) => (same(prev, next) ? prev : next));
  }, [anchorRef, placement]);

  useLayoutEffect(measure, [measure]);

  // Follow the anchor: window resizes, scrolling, size changes, and (cheaply) anything else that
  // moves it, such as status bar items before it changing width.
  useEffect(() => {
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (anchorRef.current) ro?.observe(anchorRef.current);
    if (bubble.current) ro?.observe(bubble.current);
    const timer = setInterval(measure, 500);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, { capture: true });
      ro?.disconnect();
      clearInterval(timer);
    };
  }, [anchorRef, measure]);

  if (typeof document === 'undefined') return null;
  const vertical = placement === 'top' || placement === 'bottom';
  return createPortal(
    <div
      ref={bubble}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      data-placement={placement}
      // Portalled out of the DOM, but React still bubbles its events up the component tree: a tip
      // inside a clickable card (a Wall tile) must not open that card when it is clicked.
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      onContextMenu={stop}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onClose();
      }}
      style={{ width, top: pos?.top ?? 0, left: pos?.left ?? 0 }}
      className={cn(
        // Under dialogs (z-50): a modal that opens covers the tip instead of the other way round;
        // a tip pointing into a dialog sits over it.
        layer === 'dialog' ? 'z-[60]' : 'z-40',
        'fixed box-border rounded-[10px] border border-accent bg-card shadow-dialog text-left',
        pos ? 'visible motion-safe:animate-toast-in' : 'invisible',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn('absolute w-2.5 h-2.5 rotate-45 bg-card border-accent', ARROW_SIDE[placement])}
        style={vertical ? { left: pos?.arrow ?? ARROW_INSET } : { top: pos?.arrow ?? ARROW_INSET }}
      />
      <div className="relative flex flex-col gap-1.5 pt-3 pb-3 pl-3.5 pr-3">
        <div className="flex items-start gap-2">
          <Icon name="info" size={15} className="shrink-0 mt-px text-accent" />
          <h2 id={titleId} className="m-0 flex-1 min-w-0 text-[13px] font-semibold text-ink">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close tip"
            title="Close tip"
            className="-mt-1 -mr-1 w-6 h-6 shrink-0 flex items-center justify-center rounded-sm border-0 bg-transparent text-ink-3 hover:bg-raised hover:text-ink touch:w-11 touch:h-11 touch:-mt-3 touch:-mr-3"
          >
            <Icon name="close" size={13} />
          </button>
        </div>
        <div id={bodyId} className="pl-[23px] text-[12.5px] leading-[1.45] text-ink-2">
          {children}
        </div>
        <div className="flex justify-end pt-1">
          <Button variant="secondary" size={28} onClick={onClose}>
            {closeText}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
