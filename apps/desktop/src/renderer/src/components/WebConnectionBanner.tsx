import { useEffect, useState } from 'react';
import { Button, IconButton, cn } from '@oide/ui';
import { onWebConnectionChange, webConnectionState, type WebConnectionState } from '../lib/web/bridge';

/** A short drop (Wi-Fi switch, proxy restart) is not worth a banner until it lasts this long. */
export const INTERRUPTED_GRACE_MS = 3_000;

const TEXT: Record<Exclude<WebConnectionState, 'connecting' | 'live'>, { message: string; tone: 'warn' | 'info'; reload: boolean }> = {
  interrupted: { message: 'Connection to the oIDE server lost. Reconnecting…', tone: 'warn', reload: false },
  offline: { message: 'The oIDE server cannot be reached. Waiting for it to come back…', tone: 'warn', reload: true },
  resumed: { message: 'Reconnected. Some live updates may have been missed: reload to be sure (save your work first).', tone: 'info', reload: true },
  restarted: { message: 'The oIDE server restarted. Reload to reconnect (save or copy unsaved work first).', tone: 'info', reload: true },
  unavailable: { message: 'Live updates are not reaching this page; a proxy in front of oIDE may block the event stream.', tone: 'warn', reload: true },
};

/**
 * Web mode only (ADR 0025): what the event stream is doing, with a Reload button. The page never
 * reloads by itself, so unsaved editor buffers, drafts and prompts are never thrown away. A screen's lower bar lifts it
 * (`--toast-lift`, as frame/Toasts.tsx). On a phone it is full width, in the column of BottomLines.tsx.
 */
export function WebConnectionBanner() {
  const [state, setState] = useState<WebConnectionState>(webConnectionState);
  const [shown, setShown] = useState<WebConnectionState | null>(null);
  const [dismissed, setDismissed] = useState<WebConnectionState | null>(null);

  useEffect(() => onWebConnectionChange(setState), []);

  useEffect(() => {
    // A new drop after a dismissed "Reconnected" notice must be able to show it again.
    if (state !== 'resumed') setDismissed(null);
    if (state === 'connecting' || state === 'live') {
      setShown(null);
      return;
    }
    if (state !== 'interrupted') {
      setShown(state);
      return;
    }
    const t = setTimeout(() => setShown('interrupted'), INTERRUPTED_GRACE_MS);
    return () => clearTimeout(t);
  }, [state]);

  if (!shown || shown === 'connecting' || shown === 'live' || shown === dismissed) return null;
  const t = TEXT[shown];
  return (
    <div
      role="status"
      className={cn(
        'fixed left-1/2 -translate-x-1/2 bottom-[calc(38px+var(--toast-lift,0px))] z-50 flex items-center gap-3 rounded-lg border px-3 py-2 text-[12.5px] shadow-lg bg-card phone:relative phone:left-0 phone:bottom-0 phone:translate-x-0 phone:w-full phone:box-border phone:shrink-0 phone:pointer-events-auto',
        t.tone === 'warn' ? 'border-warn text-ink' : 'border-review text-ink',
      )}
    >
      <span className="phone:flex-1 phone:min-w-0">{t.message}</span>
      {t.reload && (
        <Button variant="primary" onClick={() => location.reload()}>
          Reload
        </Button>
      )}
      {shown === 'resumed' && <IconButton icon="close" aria-label="Dismiss" onClick={() => setDismissed('resumed')} />}
    </div>
  );
}
