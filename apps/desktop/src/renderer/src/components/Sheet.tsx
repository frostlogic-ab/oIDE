import { useId, useRef, type ReactNode } from 'react';
import { IconButton } from '@oide/ui';
import { useSheet } from '../lib/useSheet';

/**
 * A sheet over the screen area of a phone for what is no side panel elsewhere (docs/wiki/pages/phone.md): an artifact's
 * files, a doc's outline. Render it while it is open, outside any positioned box of the screen. A side panel is a
 * `ResizableAside` with its `sheet` prop instead. Close, Esc and the browser's Back call `onClose`.
 */
export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onKeyDown = useSheet(ref, true, onClose);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="absolute inset-0 z-30 flex flex-col bg-panel outline-none"
    >
      <div className="shrink-0 flex items-center gap-2 pl-4 pr-1 py-0.5 border-b border-line">
        <h2 id={titleId} className="m-0 flex-1 min-w-0 truncate text-[15px] font-semibold">
          {title}
        </h2>
        <IconButton icon="close" aria-label="Close" title="Close (Esc)" className="min-w-11 min-h-11" onClick={onClose} />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
    </div>
  );
}
