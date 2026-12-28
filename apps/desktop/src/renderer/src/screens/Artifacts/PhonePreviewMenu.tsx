/**
 * "…" in a design's Preview tools on a phone (screen-artifacts.md › A design on a phone): what has no room in a row of
 * 360px. Landscape, Check and the Insert tools, which a wide window shows as buttons of their own.
 */
import { useRef } from 'react';
import type { DesignInsertTemplate } from '@oide/protocol';
import { Icon, Menu, type MenuItem } from '@oide/ui';
import { IMAGE_ACCEPT, INSERT_TOOLS } from './designInsert';
import { INSERT_ICON } from './InsertTools';

export interface PhonePreviewMenuProps {
  landscape: boolean;
  /** Turn the device; undefined at Fit, which has no device to turn. */
  onLandscape?: () => void;
  onCheck: () => void;
  checking: boolean;
  /** Insert an element; undefined on a variation's page. */
  onInsert?: (what: DesignInsertTemplate | 'image', file?: File) => void;
  /** Why Check and Insert are off (no live preview). */
  disabledReason?: string;
}

export function PhonePreviewMenu({ landscape, onLandscape, onCheck, checking, onInsert, disabledReason }: PhonePreviewMenuProps) {
  const picker = useRef<HTMLInputElement>(null);
  const off = { disabled: !!disabledReason, ...(disabledReason ? { title: disabledReason } : {}) };
  const items: MenuItem[] = [
    { id: 'landscape', label: landscape ? 'Back to portrait' : 'Landscape', icon: 'rotate', disabled: !onLandscape, ...(onLandscape ? {} : { hint: 'Pick a size first' }), onSelect: () => onLandscape?.() },
    { id: 'check', label: checking ? 'Checking…' : 'Check the design', icon: 'check', ...off, disabled: off.disabled || checking, onSelect: onCheck },
    ...(onInsert
      ? INSERT_TOOLS.map((t) => ({
          id: `insert-${t.what}`,
          label: `Insert ${t.what === 'image' ? 'image…' : t.label.toLowerCase()}`,
          icon: INSERT_ICON[t.what],
          ...off,
          onSelect: () => (t.what === 'image' ? picker.current?.click() : onInsert(t.what)),
        }))
      : []),
  ];
  return (
    <>
      <Menu portal align="end" label="More preview tools" trigger={<Icon name="more" size={16} />} triggerClassName="rounded-md px-0 justify-center text-ink-2" items={items} />
      <input
        ref={picker}
        type="file"
        accept={IMAGE_ACCEPT}
        hidden
        aria-label="Image file to insert"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) onInsert?.('image', f);
        }}
      />
    </>
  );
}
