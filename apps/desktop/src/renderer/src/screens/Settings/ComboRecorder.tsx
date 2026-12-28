import { useEffect, useRef, type KeyboardEvent } from 'react';
import { cn } from '@oide/ui';
import { comboFromEvent, comboLabel, portableCombo } from '../../lib/keymap';
import { useTouch } from '../../lib/phone';
import { describedBy, outlineBtn } from './ui';

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const plain = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;

/**
 * The key combo recorder of Settings › Keyboard shortcuts, shared with Settings › Orchestrator's push-to-talk: the
 * focused button records the next combo (portable, "Mod+Shift+K"), Save keeps it, Esc or Cancel drops it. A plain Tab
 * is never recorded, so focus can move on to Save / Cancel; Shift+Tab stays recordable (a real shortcut).
 *
 * A button opens no on-screen keyboard, so on touch it says that it needs a hardware one (a tablet can have one, and then
 * it records as ever), and until a key came a tap anywhere else leaves it, as Cancel does.
 */
export function ComboRecorder({
  title,
  titleId,
  errorId,
  combo,
  mac,
  onCombo,
  onSave,
  onCancel,
  testId,
}: {
  /** What the combo is for, for the record button's label ("New shortcut for <title>"). */
  title: string;
  titleId: string;
  errorId?: string;
  /** The combo recorded so far; undefined until a key is pressed. */
  combo: string | undefined;
  mac: boolean;
  onCombo(combo: string): void;
  onSave(combo: string): void;
  onCancel(): void;
  testId?: string;
}) {
  const touch = useTouch();
  const boxRef = useRef<HTMLSpanElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  const waiting = touch && !combo;
  useEffect(() => {
    if (!waiting) return;
    // The click, not the press: a press that scrolls the page is none. Captured, so another row's Change still opens its own.
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Node && !boxRef.current?.contains(e.target)) cancel.current();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [waiting]);
  const onRecordKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === 'Tab' && plain(e)) return;
    // Keep the key away from the app's own shortcuts while recording.
    e.preventDefault();
    e.stopPropagation();
    if (MODIFIER_KEYS.has(e.key)) return;
    if (e.key === 'Escape' && plain(e)) {
      onCancel();
      return;
    }
    onCombo(portableCombo(comboFromEvent(e.nativeEvent), mac));
  };
  return (
    <span
      ref={boxRef}
      className="flex items-center gap-1.5 flex-wrap justify-end phone:w-full phone:justify-start"
      onKeyDown={(e) => {
        // Esc still cancels after Tab moved focus on to Save / Cancel (the recorder stops its own keys).
        if (e.key !== 'Escape' || !plain(e)) return;
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      <button
        type="button"
        autoFocus
        onKeyDown={onRecordKey}
        aria-label={`New shortcut for ${title}`}
        aria-describedby={describedBy(touch ? `${titleId}-key` : undefined, `${titleId}-rec`, errorId)}
        className={cn('h-[30px] touch:min-h-11 min-w-[120px] px-3 rounded-[7px] border border-accent bg-card text-ink text-[12.5px]', !waiting && 'font-mono')}
        data-testid={testId}
      >
        {combo ? comboLabel(combo, mac) : touch ? <span id={`${titleId}-key`}>Needs a hardware keyboard</span> : 'Press keys…'}
      </button>
      <span id={`${titleId}-rec`} className="basis-full text-right phone:text-left text-[11.5px] text-ink-2 order-last">
        {waiting ? 'Press the new keys on it. Without one, tap Cancel or anywhere else.' : 'Press the new keys · Tab to move on · Esc to cancel'}
      </span>
      {!waiting && (
        <button type="button" className={outlineBtn} disabled={!combo} onClick={() => combo && onSave(combo)}>
          Save
        </button>
      )}
      <button type="button" className={outlineBtn} onClick={onCancel}>
        Cancel
      </button>
    </span>
  );
}
