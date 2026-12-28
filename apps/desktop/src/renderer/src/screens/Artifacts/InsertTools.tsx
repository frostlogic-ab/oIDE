/**
 * The Insert group of a design's Preview toolbar (screen-artifacts.md › Insert and Assets): Frame (F),
 * Text (T), Image (a file picker), Button, Input and Divider. Each adds that element at the selection
 * (inside it when it can hold elements, else after it; at the end of the page with nothing selected)
 * as a pending direct edit, and turns Select on so the new element is selected.
 */
import { useRef } from 'react';
import type { DesignInsertTemplate } from '@oide/protocol';
import { Icon, cn, type IconName } from '@oide/ui';
import { IMAGE_ACCEPT, INSERT_TOOLS } from './designInsert';

export const INSERT_ICON: Record<DesignInsertTemplate | 'image', IconName> = { frame: 'frame', text: 'text', image: 'image', button: 'button', input: 'input', divider: 'minimize' };

export interface InsertToolsProps {
  onInsert: (what: DesignInsertTemplate | 'image', file?: File) => void;
  /** Why the tools are off (no live preview). */
  disabledReason?: string;
}

export function InsertTools({ onInsert, disabledReason }: InsertToolsProps) {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div role="group" aria-label="Insert" className="h-7 touch:h-11 flex items-center rounded-md border border-line-3 overflow-hidden shrink-0">
      {INSERT_TOOLS.map((t, i) => {
        const label = t.what === 'image' ? 'Image…' : t.label;
        const title = disabledReason ?? `Insert ${t.what === 'image' ? 'an image from a file' : `a ${t.label.toLowerCase()}`}${t.key ? ` (${t.key})` : ''}`;
        return (
          <button
            key={t.what}
            type="button"
            aria-label={`Insert ${label}`}
            {...(t.key ? { 'aria-keyshortcuts': t.key } : {})}
            title={title}
            disabled={!!disabledReason}
            onClick={() => (t.what === 'image' ? picker.current?.click() : onInsert(t.what))}
            className={cn('h-full w-7 touch:w-11 flex items-center justify-center border-0 bg-transparent text-ink-2 hover:bg-raised hover:text-ink disabled:opacity-50', i > 0 && 'border-l border-line-3')}
          >
            <Icon name={INSERT_ICON[t.what]} size={14} />
          </button>
        );
      })}
      <input
        ref={picker}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        aria-label="Image file to insert"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onInsert('image', f);
        }}
      />
    </div>
  );
}
