import { forwardRef, useEffect, useId, useRef, useState, type ClipboardEvent, type FocusEvent, type KeyboardEvent } from 'react';
import { Chip } from './Chip.js';
import { cn } from './cn.js';
import { FieldShell, describedBy, type LabelledProps } from './Fields.js';
import { isTouch } from './touch.js';

export interface ChipsFieldProps extends LabelledProps {
  value: readonly string[];
  onChange: (value: string[]) => void;
  /** What is typed and not a chip yet. The form has it too, so that it can save it or ask before it is lost. */
  text: string;
  onTextChange: (text: string) => void;
  placeholder?: string;
  /** What ends a chip besides Enter, a line break and leaving the field, such as a comma. */
  separator?: RegExp;
  readOnly?: boolean;
  mono?: boolean;
  id?: string;
}

/** The chips of a text: split at line breaks and `separator`, without empty ones and those there already. */
export function chipsOf(text: string, separator?: RegExp, there: readonly string[] = []): string[] {
  const parts = text.split(/[\r\n]+/).flatMap((line) => (separator ? line.split(separator) : [line]));
  return [...new Set(parts.map((p) => p.trim()).filter((p) => p && !there.includes(p)))];
}

/**
 * A field that holds several short texts as chips. Each chip has a real remove button, which Tab reaches; the arrow keys go
 * between them, and Delete or Backspace removes the one with the focus. Backspace in the empty input goes to the last chip.
 */
export const ChipsField = forwardRef<HTMLInputElement, ChipsFieldProps>(function ChipsField(
  { label, hideLabel, hint, error, containerClassName, value, onChange, text, onTextChange, placeholder, separator, readOnly, mono, id },
  ref,
) {
  const auto = useId();
  const inputId = id ?? auto;
  const box = useRef<HTMLDivElement>(null);
  /** Said to a screen reader: a chip that comes or goes changes nothing that has the focus. */
  const [said, setSaid] = useState('');
  /** The chip that gets the focus once the removed one is gone. */
  const [next, setNext] = useState<{ at: number }>();

  const buttons = () => [...(box.current?.querySelectorAll<HTMLButtonElement>('li button') ?? [])];
  const input = () => box.current?.querySelector('input');

  useEffect(() => {
    if (!next) return;
    const all = buttons();
    const chip = all[Math.min(next.at, all.length - 1)];
    // By touch the input would open the keyboard.
    (chip ?? (isTouch() ? box.current : input()))?.focus();
  }, [next]);

  const add = (typed: string, rest = '') => {
    const more = chipsOf(typed, separator, value);
    if (more.length) {
      onChange([...value, ...more]);
      setSaid(`${more.join(', ')} added`);
    }
    onTextChange(rest);
  };
  const remove = (at: number) => {
    if (readOnly) return;
    setSaid(`${value[at]} removed`);
    onChange(value.filter((_, i) => i !== at));
    setNext({ at });
  };

  const onType = (typed: string) => {
    // What is after the last separator is still being typed.
    const parts = separator ? typed.split(separator) : [typed];
    if (parts.length > 1) add(parts.slice(0, -1).join('\n'), parts.at(-1));
    else onTextChange(typed);
  };
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    // An input drops line breaks, which would join two chips into one.
    if (readOnly || !/[\r\n]/.test(pasted.trim())) return;
    e.preventDefault();
    add(`${text}${pasted}`);
  };
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (readOnly || e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && text.trim()) {
      e.preventDefault();
      add(text);
    } else if ((e.key === 'Backspace' || e.key === 'ArrowLeft') && !text && value.length) {
      e.preventDefault();
      buttons().at(-1)?.focus();
    }
  };
  const onChipKey = (e: KeyboardEvent, at: number) => {
    if (e.key === 'Delete' || e.key === 'Backspace') remove(at);
    else if (e.key === 'ArrowLeft') buttons()[at - 1]?.focus();
    else if (e.key === 'ArrowRight') (buttons()[at + 1] ?? input())?.focus();
    else return;
    e.preventDefault();
  };
  const onBlur = (e: FocusEvent<HTMLInputElement>) => {
    // Still the active element: only the window lost the focus, and the person may come back to type on.
    if (!readOnly && text.trim() && document.activeElement !== e.target) add(text);
  };

  return (
    <FieldShell id={inputId} label={label} hideLabel={hideLabel} hint={hint} error={error} containerClassName={containerClassName}>
      <div
        ref={box}
        tabIndex={-1}
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          input()?.focus();
        }}
        className={cn(
          'flex flex-wrap items-center gap-1.5 min-h-[34px] touch:min-h-11 box-border px-1.5 py-[3px] rounded-md border bg-card cursor-text outline-none has-[input:focus]:border-accent',
          error ? 'border-bad-line' : 'border-line-3',
        )}
      >
        {value.length > 0 && (
          <ul className="contents list-none">
            {value.map((v, i) => (
              <li key={v} className="min-w-0 max-w-full flex" onKeyDown={(e) => onChipKey(e, i)}>
                <Chip
                  onRemove={() => remove(i)}
                  removeLabel={`Remove ${v}`}
                  className={cn('max-w-full h-auto! min-h-[26px] box-border whitespace-normal! touch:min-h-11 touch:rounded-[22px]', mono && 'font-mono')}
                >
                  <span className="min-w-0 wrap-anywhere">{v}</span>
                </Chip>
              </li>
            ))}
          </ul>
        )}
        <input
          ref={ref}
          id={inputId}
          type="text"
          value={text}
          readOnly={readOnly}
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="enter"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(inputId, hint, error)}
          onChange={(e) => onType(e.target.value)}
          onPaste={onPaste}
          onKeyDown={onInputKey}
          onBlur={onBlur}
          className="flex-1 min-w-[110px] h-[26px] touch:min-h-11 px-1 border-0 bg-transparent outline-none text-[13px] text-ink placeholder:text-ink-3"
        />
      </div>
      <span role="status" className="sr-only">
        {said}
      </span>
    </FieldShell>
  );
});
