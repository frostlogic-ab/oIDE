import { useEffect, useRef, type Ref } from 'react';
import type { VaultStatus } from '@oide/protocol';

/** For the words that say the Vault's state (`StateText`): they take the focus when the state changed and what had it is gone. */
export function useStateFocus(state: VaultStatus['state'] | undefined): Ref<HTMLElement> {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(state);
  /** The state changed, but a dialog still has the focus: it goes when that closes. */
  const due = useRef(false);
  useEffect(() => {
    if (shown.current && shown.current !== state) due.current = true;
    shown.current = state;
    const settle = () => {
      if (!due.current || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      due.current = false;
      if (!document.activeElement || document.activeElement === document.body) ref.current?.focus();
    };
    // After the browser took the focus from what was removed, here and with each dialog that closes.
    const watch = new MutationObserver(settle);
    if (due.current) watch.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(settle, 0);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [state]);
  return ref;
}
