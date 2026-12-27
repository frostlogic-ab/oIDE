import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefCallback } from 'react';
import { createPortal } from 'react-dom';
import { cn } from './cn.js';
import { Icon, type IconName } from './Icon.js';
import { isPhone, isTouch } from './touch.js';

export interface MenuItem {
  id: string;
  label: ReactNode;
  onSelect: () => void;
  icon?: IconName;
  disabled?: boolean;
  danger?: boolean;
  /** Shortcut hint shown on the right. */
  hint?: ReactNode;
  /** Set on every item of a pick-one menu: the item becomes `menuitemradio` and the checked one shows a tick. */
  checked?: boolean;
  /** Longer explanation on hover (why an item is disabled, for example). */
  title?: string;
}

export interface MenuProps {
  /** Trigger content. */
  trigger: ReactNode;
  /** Accessible label for the trigger (required when the trigger is icon-only). */
  label?: string;
  /** Native hover hint on the trigger (works inside clipping boxes, unlike Tooltip). */
  triggerTitle?: string;
  items: ReadonlyArray<MenuItem>;
  align?: 'start' | 'end';
  /** Open below the trigger (default) or above it, for triggers at the bottom edge (the status bar). */
  side?: 'bottom' | 'top';
  triggerClassName?: string;
  /** The trigger button, for a caller that gives it the focus or asks whether it is on screen. */
  triggerRef?: RefCallback<HTMLButtonElement>;
  className?: string;
  /**
   * Render the list in `document.body` at a fixed position under the trigger, for triggers inside
   * a box that clips (`overflow: hidden`). It closes when the window resizes or a box holding the
   * trigger scrolls, instead of drifting; other scrollers leave it open. By touch it follows its trigger
   * instead (opening it can close the keyboard, which resizes the window).
   */
  portal?: boolean;
}

/** On a phone the list keeps this far from the window's edges (px). */
const MARGIN = 4;

/** Dropdown menu button: role="menu", arrow keys / Home / End, Enter selects, Esc closes. */
export function Menu({ trigger, label, triggerTitle, items, align = 'start', side = 'bottom', triggerClassName, triggerRef, className, portal = false }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<CSSProperties>({});
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();

  const place = () => {
    if (!portal || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const v = side === 'top' ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 };
    setPos(align === 'end' ? { ...v, right: window.innerWidth - r.right } : { ...v, left: r.left });
  };
  const placeRef = useRef(place);
  placeRef.current = place;

  // A small window has no room beside most triggers: the list slides back inside it.
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el || !(isPhone() || isTouch())) return;
    el.style.translate = '';
    const r = el.getBoundingClientRect();
    const dx = Math.max(MARGIN - r.left, Math.min(0, window.innerWidth - MARGIN - r.right));
    const dy = Math.max(MARGIN - r.top, Math.min(0, window.innerHeight - MARGIN - r.bottom));
    if (dx || dy) el.style.translate = `${dx}px ${dy}px`;
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const t = e.target as Node;
      if (wrap.current?.contains(t) || list.current?.contains(t)) return;
      setOpen(false);
    };
    const stopDown = () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    if (!portal) return stopDown;
    const touch = isTouch();
    // A fixed list would drift away from its trigger: close when the trigger itself moves (the window
    // resizes, or a box holding the trigger scrolls). Other scrollers, like a transcript that follows
    // streamed text, leave it open.
    const onMove = (e: Event) => {
      if (e.type === 'scroll') {
        const t = e.target;
        const holdsTrigger = t === document || t === window || (t instanceof Node && !!btn.current && t.contains(btn.current));
        if (!holdsTrigger) return;
      }
      if (touch) placeRef.current();
      else setOpen(false);
    };
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      stopDown();
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open, portal]);

  useEffect(() => {
    if (open) itemRefs.current[active]?.focus();
  }, [open, active]);

  const enabledIdx = items.map((it, i) => (it.disabled ? -1 : i)).filter((i) => i >= 0);
  const move = (dir: 1 | -1) => {
    if (!enabledIdx.length) return;
    const pos = enabledIdx.indexOf(active);
    const next = enabledIdx[(pos + dir + enabledIdx.length) % enabledIdx.length]!;
    setActive(next);
  };

  const openMenu = (focusLast = false) => {
    place();
    // A pick-one menu opens on the current choice (also with ArrowUp, by design).
    const checked = items.findIndex((it) => it.checked && !it.disabled);
    setActive(checked >= 0 ? checked : focusLast ? (enabledIdx[enabledIdx.length - 1] ?? 0) : (enabledIdx[0] ?? 0));
    setOpen(true);
  };

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };

  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(1);
    else if (e.key === 'ArrowUp') move(-1);
    else if (e.key === 'Home') setActive(enabledIdx[0] ?? 0);
    else if (e.key === 'End') setActive(enabledIdx[enabledIdx.length - 1] ?? 0);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') {
      // Back to the trigger, then let Tab move on from there (focus never drops to <body>).
      close();
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const popup = (
    <div
      ref={list}
      id={menuId}
      role="menu"
      aria-label={label}
      onKeyDown={onMenuKey}
      style={portal ? pos : undefined}
      className={cn(
        // Long menus (a project's run scripts) scroll instead of running off the window. As wide as its
        // longest item (the popup sits on a narrow trigger, which would otherwise squeeze it to min-w).
        'z-40 w-max min-w-[180px] max-w-[min(28rem,90vw)] max-h-[min(calc(var(--app-height)*0.7),480px)] phone:max-h-[calc(var(--app-height)*0.8)] overflow-y-auto py-1 rounded-md border border-line-3 bg-card shadow-dialog',
        portal ? 'fixed' : cn('absolute', side === 'top' ? 'bottom-[calc(100%+4px)]' : 'top-[calc(100%+4px)]', align === 'end' ? 'right-0' : 'left-0'),
      )}
    >
      {items.map((it, i) => (
        <button
          key={it.id}
          ref={(el) => {
            itemRefs.current[i] = el;
          }}
          type="button"
          role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={it.checked}
          title={it.title}
          tabIndex={i === active ? 0 : -1}
          disabled={it.disabled}
          onMouseEnter={() => !it.disabled && setActive(i)}
          onClick={() => {
            close();
            it.onSelect();
          }}
          className={cn(
            // min-h: a label that still wraps (at the max width) grows its row instead of overlapping the next.
            'w-full flex items-center gap-2 min-h-8 touch:min-h-11 py-1 px-3 border-0 text-left text-[12.5px] disabled:opacity-50',
            i === active ? 'bg-selected' : 'bg-transparent',
            it.danger ? 'text-bad' : 'text-ink',
          )}
        >
          {it.checked !== undefined ? (
            <Icon name="check" size={14} className={it.checked ? 'text-accent' : 'invisible'} />
          ) : (
            it.icon && <Icon name={it.icon} size={14} className="text-ink-3" />
          )}
          <span className="flex-1">{it.label}</span>
          {it.hint && <span className="shrink-0 whitespace-nowrap text-ink-3 text-[11px]">{it.hint}</span>}
        </button>
      ))}
    </div>
  );

  return (
    <div ref={wrap} className={cn('relative inline-flex', className)}>
      <button
        ref={(el) => {
          btn.current = el;
          triggerRef?.(el);
        }}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        title={triggerTitle}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            openMenu(e.key === 'ArrowUp');
          }
        }}
        className={cn(
          'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-sm border border-line-3 bg-transparent text-ink text-[12px] hover:bg-raised touch:min-w-11 touch:min-h-11',
          triggerClassName,
        )}
      >
        {trigger}
      </button>
      {open && (portal ? createPortal(popup, document.body) : popup)}
    </div>
  );
}
