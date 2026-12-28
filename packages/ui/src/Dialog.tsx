import { Children, useEffect, useId, useInsertionEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { cn } from './cn.js';
import { IconButton } from './Button.js';
import { isTouch } from './touch.js';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  /** Heading text; becomes the dialog's accessible name. */
  title: ReactNode;
  /** Optional line under the title. */
  description?: ReactNode;
  children?: ReactNode;
  /** Footer actions (right-aligned). */
  footer?: ReactNode;
  /** 440 (confirm), 560, 720 (Spawn), in px; or a CSS length (Sketch: "90vw"). */
  width?: number | string;
  /**
   * `center` for confirms, `top` (64px from top) for large forms like Spawn. Both cap the height at the visible
   * window (without the keyboard) and scroll the body, so popovers inside must portal out (`Menu portal`) or they
   * are clipped. On a phone both take the full width, 8px from the edges.
   */
  position?: 'center' | 'top';
  /** Show the close (×) button in the header. Default true for `top`, false for `center`. */
  showClose?: boolean;
  /** Extra header buttons, placed just before the close (×) button (Spawn: Minimize). */
  headerActions?: ReactNode;
  /** Close when the scrim is clicked. Default true. */
  dismissOnScrim?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  /** Leading visual (e.g. the 44px context ring in the compact confirm). */
  icon?: ReactNode;
  className?: string;
  /** Accessible label override (when the title is not plain text). */
  'aria-label'?: string;
}

/**
 * Accessible modal: role="dialog" + aria-modal, labelled by its title, focus moves in on open and
 * is trapped (Tab / Shift+Tab cycle), Esc closes, focus returns to the opener on close.
 * With the keyboard open on a turned phone (`writing-low:`) title and footer scroll with the body, or no field had room.
 * Esc is `preventDefault`ed so the keymap service does not also handle it.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 440,
  position = 'center',
  showClose,
  headerActions,
  dismissOnScrim = true,
  initialFocus,
  icon,
  className,
  'aria-label': ariaLabel,
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const close = showClose ?? position === 'top';

  /** What had the focus before the content was there. */
  const before = useRef<Element | null>(null);
  /** The field that took the focus itself (`autoFocus`). */
  const ownField = useRef<HTMLElement | null>(null);

  // React applies `autoFocus` between these two: insertion effects run before it, layout effects after it.
  useInsertionEffect(() => {
    if (!open) return;
    before.current = document.activeElement;
    ownField.current = null;
  }, [open]);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (open && ref.current?.contains(active)) ownField.current = active as HTMLElement;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Outside this dialog, what has the focus now is the opener: a dialog this one replaces has just given it back.
    const active = document.activeElement;
    const opener = (ref.current?.contains(active) ? before.current : active) as HTMLElement | null;
    const t = setTimeout(() => {
      // A field that took focus itself (`autoFocus`) keeps it: moving on would land on the header's ×.
      if (ref.current?.contains(document.activeElement) && !initialFocus?.current) return;
      const target = initialFocus?.current ?? ownField.current ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE) ?? ref.current;
      target?.focus();
    }, 0);
    return () => {
      clearTimeout(t);
      // By touch the opener may be far from what was pressed (a long press moves no focus): no scroll to it.
      if (opener && document.contains(opener)) opener.focus({ preventScroll: isTouch() });
    };
  }, [open, initialFocus]);

  if (!open) return null;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className={cn(
        'fixed inset-x-0 top-(--app-top) h-(--app-height) z-50 flex justify-center p-4 phone:p-2 box-border bg-scrim',
        position === 'center' ? 'items-center' : 'items-start pt-16',
      )}
      onMouseDown={(e) => {
        if (dismissOnScrim && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabel ? undefined : titleId}
        aria-label={ariaLabel}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={cn(
          'flex flex-col max-w-full max-h-full phone:w-full! phone:min-w-0 phone:min-h-0 touch:min-h-0 writing-low:overflow-y-auto bg-card border border-line-3 shadow-dialog box-border outline-none',
          position === 'center' ? 'gap-3.5 p-5 phone:p-4 rounded-2xl' : 'rounded-3xl overflow-hidden',
          className,
        )}
        style={{ width }}
      >
        {position === 'center' ? (
          <>
            <div className="flex items-center gap-3 shrink-0">
              {icon}
              <div className="flex flex-col gap-[3px] flex-1 min-w-0">
                <h2 id={titleId} className="m-0 text-[15px] font-semibold phone:wrap-anywhere">
                  {title}
                </h2>
                {description && (
                  <span id={descId} className="text-[12.5px] text-ink-3 wrap-anywhere phone:max-h-[calc(var(--app-height)*0.25)] phone:overflow-y-auto">
                    {description}
                  </span>
                )}
              </div>
              {headerActions}
              {close && <IconButton icon="close" aria-label="Close" size={32} onClick={onClose} className="touch:-mr-2.5" />}
            </div>
            {/* The body takes what the header and footer leave of the capped height and scrolls, so a tall
                dialog on a short window keeps its footer actions on screen. It bleeds into the dialog's
                padding (-mx-5 px-5, -my-2 py-2) so focus rings and small overhangs are not clipped. */}
            {Children.toArray(children).length > 0 && (
              <div className="flex flex-col gap-3.5 min-h-0 min-w-0 -mx-5 px-5 phone:-mx-4 phone:px-4 -my-2 py-2 overflow-y-auto overflow-x-hidden writing-low:shrink-0 writing-low:overflow-visible">
                {children}
              </div>
            )}
            {footer && <div className="flex flex-wrap justify-end gap-2 shrink-0">{footer}</div>}
          </>
        ) : (
          <>
            <div className="flex items-center gap-2.5 px-5 py-4 phone:py-2.5 border-b border-line shrink-0">
              {icon}
              <h2 id={titleId} className="m-0 text-[16px] font-semibold flex-1">
                {title}
              </h2>
              {headerActions}
              {close && <IconButton icon="close" aria-label="Close" size={32} onClick={onClose} className="touch:-mr-2.5" />}
            </div>
            {description && (
              <p id={descId} className="m-0 px-5 pt-3 text-[12.5px] text-ink-3 wrap-anywhere shrink-0 phone:max-h-[calc(var(--app-height)*0.25)] phone:overflow-y-auto">
                {description}
              </p>
            )}
            <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden writing-low:flex-none writing-low:overflow-visible">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 px-5 py-4 phone:py-2.5 border-t border-line shrink-0">{footer}</div>}
          </>
        )}
      </div>
    </div>
  );
}
