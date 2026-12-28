import { useEffect, type ReactNode } from 'react';
import { Icon } from '@oide/ui';
import type { BarKey } from './touchKeys';

export interface KeyBarProps {
  /** Ctrl is on, for the next key. */
  ctrl: boolean;
  /** Copy or Copy link just worked: its button shows a check mark. */
  copied?: 'text' | 'link';
  /** A link is in view: Copy link shows. */
  hasLink: boolean;
  onKey: (key: BarKey) => void;
  onCtrl: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onCopyLink: () => void;
}

const ARROWS = [
  ['left', 'Left arrow', 'M19 12H5m6-6l-6 6 6 6'],
  ['up', 'Up arrow', 'M12 19V5m-6 6l6-6 6 6'],
  ['down', 'Down arrow', 'M12 5v14m-6-6l6 6 6-6'],
  ['right', 'Right arrow', 'M5 12h14m-6-6l6 6-6 6'],
] as const;

const BAR_HEIGHT = '49px';

/**
 * The keys a phone's keyboard does not have, in a row under the terminal and so right above the keyboard (TerminalView
 * shows it on touch only). It scrolls sideways. Pressing a button moves no focus, so the keyboard stays as it is, open or closed.
 */
export function KeyBar({ ctrl, copied, hasLink, onKey, onCtrl, onCopy, onPaste, onCopyLink }: KeyBarProps) {
  // At a screen's lower edge (Files) toasts stand above the bar. Focus lifts them higher already, over its message box.
  useEffect(() => {
    const { style } = document.documentElement;
    if (style.getPropertyValue('--toast-lift')) return;
    style.setProperty('--toast-lift', BAR_HEIGHT);
    return () => {
      if (style.getPropertyValue('--toast-lift') === BAR_HEIGHT) style.removeProperty('--toast-lift');
    };
  }, []);

  return (
    <div
      role="group"
      aria-label="Terminal keys"
      onMouseDown={(e) => e.preventDefault()}
      className="shrink-0 flex items-center gap-1 px-1 py-0.5 overflow-x-auto [scrollbar-width:none] border-t border-line bg-panel"
    >
      <Key onPress={() => onKey('esc')}>Esc</Key>
      <Key onPress={() => onKey('tab')}>Tab</Key>
      <Key pressed={ctrl} onPress={onCtrl}>
        Ctrl
      </Key>
      {ARROWS.map(([key, label, d]) => (
        <Key key={key} label={label} onPress={() => onKey(key)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={d} />
          </svg>
        </Key>
      ))}
      <Key onPress={() => onKey('enter')}>Enter</Key>
      <Key onPress={() => onKey('interrupt')}>Ctrl+C</Key>
      <Key onPress={onCopy}>
        <Icon name={copied === 'text' ? 'check' : 'copy'} size={14} />
        Copy
      </Key>
      <Key onPress={onPaste}>
        <Icon name="clipboard" size={14} />
        Paste
      </Key>
      {/* Last, so that no key moves when a link comes into view. */}
      {hasLink && (
        <Key onPress={onCopyLink}>
          <Icon name={copied === 'link' ? 'check' : 'link'} size={14} />
          Copy link
        </Key>
      )}
      <span role="status" className="sr-only">
        {copied ? (copied === 'link' ? 'Link copied' : 'Copied') : ''}
      </span>
    </div>
  );
}

function Key({ label, pressed, onPress, children }: { label?: string; pressed?: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onPress}
      className={`h-11 min-w-11 px-2.5 shrink-0 flex items-center justify-center gap-1.5 rounded-md border text-[13px] whitespace-nowrap cursor-pointer touch-manipulation select-none ${
        pressed ? 'border-accent bg-selected text-ink' : 'border-line-2 bg-card text-ink-2 active:bg-raised'
      }`}
    >
      {children}
    </button>
  );
}
