import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn.js';
import { isTouch } from './touch.js';

export type TooltipPlacement = 'top' | 'top-start' | 'top-end' | 'bottom' | 'bottom-start' | 'bottom-end';

export interface TooltipProps {
  content: ReactNode;
  /** A single focusable element (button, link). Receives `aria-describedby`. */
  children: ReactElement<{ 'aria-describedby'?: string }>;
  placement?: TooltipPlacement;
  /** Classes for the bubble. */
  className?: string;
  /** Classes for the wrapper around the trigger (e.g. `flex w-full` so a truncating trigger can fill its row). */
  anchorClassName?: string;
  /**
   * Render the bubble in `document.body` at fixed coordinates, so a scrolling or clipping
   * ancestor (`overflow: auto`) cannot cut it off. Off by default: the pure-CSS bubble is cheaper.
   */
  portal?: boolean;
  /**
   * Nothing to say right now: no bubble and no `aria-describedby`, but the same element tree, so the
   * trigger stays mounted (keeps focus, a live region keeps announcing) when the tooltip comes and goes.
   */
  disabled?: boolean;
  /**
   * With `portal`: a tap shows the bubble until the next tap anywhere, for a trigger that has nothing else to do
   * (an info button). Otherwise a tap never shows it: the tap is for the trigger's own action.
   */
  showOnTap?: boolean;
}

const PLACEMENT: Record<TooltipPlacement, string> = {
  top: 'bottom-[calc(100%+6px)] left-1/2 -translate-x-1/2',
  'top-start': 'bottom-[calc(100%+6px)] left-0',
  'top-end': 'bottom-[calc(100%+6px)] right-0',
  bottom: 'top-[calc(100%+6px)] left-1/2 -translate-x-1/2',
  'bottom-start': 'top-[calc(100%+6px)] left-0',
  'bottom-end': 'top-[calc(100%+6px)] right-0',
};

const BUBBLE = 'pointer-events-none whitespace-nowrap px-2.5 py-[7px] rounded-[7px] bg-toast text-on-accent text-[12px] font-medium shadow-tip';
const GAP = 6;
/** A portalled bubble keeps this far from the window's edges (px). */
const EDGE = 8;
/** Focus brings a trigger into view with a scroll right after it: within this time (ms) the bubble follows instead of closing. */
const FOCUS_SCROLL_MS = 200;

/** Fixed-position style for a portalled bubble next to `rect`, in viewport coordinates. */
export function tooltipPosition(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right' | 'width'>,
  placement: TooltipPlacement,
  viewportWidth: number,
): CSSProperties {
  const above = placement.startsWith('top');
  const style: CSSProperties = above ? { top: rect.top - GAP } : { top: rect.bottom + GAP };
  const shiftY = above ? '-100%' : '0';
  if (placement.endsWith('-start')) return { ...style, left: rect.left, transform: `translateY(${shiftY})` };
  if (placement.endsWith('-end')) return { ...style, right: viewportWidth - rect.right, transform: `translateY(${shiftY})` };
  return { ...style, left: rect.left + rect.width / 2, transform: `translate(-50%, ${shiftY})` };
}

/**
 * Canvas tooltip (`.tip`): light #E6E8EB bubble, dark 12px/500 text, shown on hover and on
 * keyboard focus of the trigger. Pure CSS, no portal, unless `portal` is set; either way the
 * trigger keeps its own semantics. By touch only keyboard focus shows it (see `showOnTap`): a tap
 * focuses the trigger too, and the bubble would stay until the next tap elsewhere.
 */
export function Tooltip({ content, children, placement = 'top', className, anchorClassName, portal = false, disabled = false, showOnTap = false }: TooltipProps) {
  const id = useId();
  const trigger = isValidElement(children) ? cloneElement(children, { 'aria-describedby': disabled ? undefined : id }) : children;
  if (portal) {
    return (
      <PortalTooltip id={id} content={content} placement={placement} className={className} anchorClassName={anchorClassName} disabled={disabled} showOnTap={showOnTap}>
        {trigger}
      </PortalTooltip>
    );
  }
  return (
    <span className={cn('relative inline-flex group/tip', anchorClassName)}>
      {trigger}
      <span
        id={id}
        role="tooltip"
        className={cn(
          'absolute z-30 hidden',
          !disabled && 'group-hover/tip:block not-touch:group-focus-within/tip:block touch:group-has-focus-visible/tip:block',
          BUBBLE,
          PLACEMENT[placement],
          className,
        )}
      >
        {content}
      </span>
    </span>
  );
}

interface PortalTooltipProps {
  id: string;
  content: ReactNode;
  placement: TooltipPlacement;
  className?: string;
  anchorClassName?: string;
  disabled: boolean;
  showOnTap: boolean;
  children: ReactNode;
}

function PortalTooltip({ id, content, placement, className, anchorClassName, disabled, showOnTap, children }: PortalTooltipProps) {
  const anchor = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  // Hover and focus each hold the bubble open; it closes when neither does.
  const holds = useRef({ hover: false, focus: false });
  // A press (click, drag) closes the bubble, and the focus it gives the trigger does not reopen it:
  // only keyboard focus does.
  const pressed = useRef(false);
  const focusedAt = useRef(0);
  /** Whether the bubble was open when the finger went down: that tap closes it. */
  const wasOpen = useRef(false);
  const show = (why: 'hover' | 'focus') => {
    if (disabled) return;
    holds.current[why] = true;
    if (why === 'focus') focusedAt.current = performance.now();
    const rect = anchor.current?.getBoundingClientRect();
    if (rect) setStyle(tooltipPosition(rect, placement, window.innerWidth));
  };
  const release = (why: 'hover' | 'focus') => {
    holds.current[why] = false;
    if (!holds.current.hover && !holds.current.focus) setStyle(null);
  };
  const hide = () => setStyle(null);
  const press = () => {
    pressed.current = true;
    holds.current = { hover: false, focus: false };
    hide();
  };

  // Switched off while open: it closes, and does not come back stale when switched on again.
  useEffect(() => {
    if (disabled) setStyle(null);
  }, [disabled]);

  // A bubble under its trigger that would run past the window's bottom goes above it, when there is room.
  // Kept inside the window: a wide bubble near the right (or left) edge slides back in. Measured after
  // every render while open, so content that changes while it shows is measured again. A bubble placed
  // by `right` (the -end placements) moves through its right margin, the others through the left one.
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!style || !el) return;
    el.style.marginLeft = '';
    el.style.marginRight = '';
    const trigger = anchor.current?.getBoundingClientRect();
    if (trigger && placement.startsWith('bottom')) {
      const put = ({ top, transform }: CSSProperties) => {
        el.style.top = `${top}px`;
        el.style.transform = String(transform);
      };
      put(style);
      const { bottom, height } = el.getBoundingClientRect();
      if (bottom > window.innerHeight - EDGE && trigger.top - GAP - height >= EDGE) {
        put(tooltipPosition(trigger, placement.replace('bottom', 'top') as TooltipPlacement, window.innerWidth));
      }
    }
    const r = el.getBoundingClientRect();
    const max = window.innerWidth - EDGE;
    let dx = r.right > max ? max - r.right : 0;
    if (r.left + dx < EDGE) dx = EDGE - r.left;
    if (!dx) return;
    if (style.right !== undefined) el.style.marginRight = `${-dx}px`;
    else el.style.marginLeft = `${dx}px`;
  });

  // Opened by a tap: the next one elsewhere closes it. Nothing else would (an iPhone does not focus a tapped button).
  const open = !!style;
  useEffect(() => {
    if (!open || !isTouch()) return;
    const onDown = (e: globalThis.Event) => {
      if (anchor.current?.contains(e.target as Node)) return;
      holds.current = { hover: false, focus: false };
      hide();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  // The bubble is pinned to where the trigger was: any scroll (the list, the Wall) hides it, but for the one with
  // which keyboard focus brings the trigger into view in its own scroll box.
  // Escape dismisses it wherever focus is, also when only hover opened it (WCAG 1.4.13). The event
  // goes on: the Wall's or a dialog's own Escape still runs.
  useEffect(() => {
    if (!style) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      holds.current = { hover: false, focus: false };
      hide();
    };
    const onScroll = (e: globalThis.Event) => {
      const box = e.target instanceof Element && anchor.current && e.target.contains(anchor.current) ? anchor.current : undefined;
      if (box && holds.current.focus && performance.now() - focusedAt.current < FOCUS_SCROLL_MS) {
        setStyle(tooltipPosition(box.getBoundingClientRect(), placement, window.innerWidth));
      } else hide();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', hide);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', hide);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [style, placement]);

  return (
    <span
      ref={anchor}
      className={cn('relative inline-flex min-w-0 max-w-full', anchorClassName)}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') show('hover');
      }}
      onPointerLeave={() => {
        // A press that ends outside the trigger (and never focused it) must not swallow a later keyboard focus.
        pressed.current = false;
        release('hover');
      }}
      onPointerDown={() => {
        wasOpen.current = open;
        press();
      }}
      onClick={() => {
        if (showOnTap && isTouch() && !wasOpen.current) show('hover');
      }}
      onPointerUp={() => (pressed.current = false)}
      onFocus={(e) => {
        // A tap focuses the trigger after the finger lifted, and so does a menu that closes after a tap.
        if (isTouch() && !e.target.matches(':focus-visible')) return;
        if (!pressed.current) show('focus');
      }}
      onBlur={() => {
        pressed.current = false;
        release('focus');
      }}
    >
      {children}
      {/* Always mounted so `aria-describedby` resolves; hidden until hover or focus. */}
      {typeof document !== 'undefined' &&
        !disabled &&
        createPortal(
          <span ref={bubble} id={id} role="tooltip" data-open={style ? '' : undefined} style={style ?? undefined} className={cn('fixed z-50', BUBBLE, !style && 'hidden', className)}>
            {content}
          </span>,
          document.body,
        )}
    </span>
  );
}
