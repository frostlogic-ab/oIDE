import { useId, useRef, type ReactNode } from 'react';
import { IconButton } from '@oide/ui';
import { useSheet } from '../../lib/useSheet';

/**
 * A sheet of the phone's bottom bar (More, Status): it stands on the bar, as high as its content up to the top bar, over a
 * scrim. A tap beside it, Close, Esc and the browser's Back close it. Its parent is the bar's own box (`relative`).
 */
export function PhoneSheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onKeyDown = useSheet(ref, true, onClose);
  return (
    <div
      className="absolute inset-x-0 bottom-full h-[calc(var(--app-height)-var(--spacing-header)-100%)] z-[45] flex flex-col justify-end bg-scrim"
      // z-45: over a teaching tip (z-40), under dialogs and the toasts.
      // On click, not on press: the click that follows a press would land on what lies under the scrim.
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="max-h-full min-h-0 flex flex-col rounded-t-2xl border-t border-line-3 bg-panel shadow-dialog outline-none"
      >
        <div className="shrink-0 flex items-center gap-2 pl-4 pr-1 py-0.5 border-b border-line">
          <h2 id={titleId} className="m-0 flex-1 min-w-0 truncate text-[15px] font-semibold">
            {title}
          </h2>
          <IconButton icon="close" aria-label="Close" className="min-w-11 min-h-11" onClick={onClose} />
        </div>
        <div className="min-h-0 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}
