import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react';
import { isPhone } from '@oide/ui';
import { useBackStep } from './backStep';
import { useKeymapScope } from './useKeymap';

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[contenteditable="true"],[tabindex]:not([tabindex="-1"])';

/** The control pressed last. An iPhone gives a tapped button no focus, so `activeElement` alone does not name the opener. */
let pressed: HTMLElement | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => (pressed = e.target instanceof Element ? e.target.closest<HTMLElement>(FOCUSABLE) : null), true);
}

const hasFocus = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el !== document.body;

/**
 * The behaviour of a sheet over the screen while `open`: focus moves into `ref`, Tab stays in it and focus returns to what
 * opened it; Esc and the browser's Back close it. Put the returned handler on the same element, which has `tabIndex={-1}`.
 */
export function useSheet(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): (e: KeyboardEvent<HTMLElement>) => void {
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const sheet = ref.current;
    if (!open || !sheet) return;
    // Already inside: a person who types here turned the phone, so the field keeps the focus.
    if (!sheet.contains(document.activeElement)) {
      opener.current = hasFocus(document.activeElement) ? document.activeElement : pressed;
      sheet.focus({ preventScroll: true });
    }
    return () => {
      // The window got wide: the panel is beside the main area again, with whatever has the focus.
      if (!isPhone()) return;
      const now = document.activeElement;
      // Closing it moved the focus on (a dialog, a field): leave it there.
      if (hasFocus(now) && !sheet.contains(now)) return;
      // Without a scroll: what the sheet covered is where the person left it.
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, [ref, open]);

  useBackStep(open, onClose);
  // For a focus outside the sheet (a tap on the top bar): inside it the handler below gets the key first.
  useKeymapScope('sheet', { 'view.back': () => onClose(), 'nav.back': () => onClose() }, { enabled: open });

  return (e) => {
    const sheet = ref.current;
    // A dialog or menu opened from the sheet handles its own keys.
    if (!open || !sheet || e.defaultPrevented || e.nativeEvent.isComposing || (e.target as Element).closest('[aria-modal="true"]') !== sheet) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...sheet.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.checkVisibility?.() ?? true);
    const [first, last] = [items[0], items[items.length - 1]];
    const at = document.activeElement;
    const next = e.shiftKey ? (at === first || at === sheet ? last : null) : at === last ? first : null;
    if (!next) return;
    e.preventDefault();
    next.focus();
  };
}
