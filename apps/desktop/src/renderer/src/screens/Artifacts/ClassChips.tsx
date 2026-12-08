/**
 * The Design panel's Classes section for a React element (screen-artifacts.md › Design panel): the
 * classes of its `className` string as chips. × removes one; the field adds one, completing the
 * default theme's utilities (tailwind.ts `tailwindCompletions`) as you type. Each change is a pending
 * edit like the fields' (Undo, Save, Discard). A `className` written as code (`cx(…)`) shows no chips:
 * the agent changes it.
 */
import { useId, useMemo, useState, type FormEvent } from 'react';
import { isTailwindClassToken, tailwindCompletions } from '@oide/protocol';
import { cn } from '@oide/ui';

export interface ClassChipsProps {
  /** The classes as they will be once the pending edits are saved; null while unknown. */
  classes: readonly string[] | null;
  /** The `className` is code: no chips. */
  code?: boolean;
  disabled?: boolean;
  onChange: (cls: string, on: boolean) => void;
}

export function ClassChips({ classes, code, disabled, onChange }: ClassChipsProps) {
  const headingId = useId();
  const listId = useId();
  const [draft, setDraft] = useState('');
  const options = useMemo(() => tailwindCompletions(draft, 40), [draft]);
  const value = draft.trim();
  const valid = isTailwindClassToken(value);
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || disabled) return;
    if (!classes?.includes(value)) onChange(value, true);
    setDraft('');
  };
  return (
    <section aria-labelledby={headingId} className="px-3 py-2.5 border-b border-line flex flex-col gap-2">
      <h3 id={headingId} className="m-0 text-[11.5px] font-semibold text-ink-2 uppercase tracking-[0.04em]">
        Classes
      </h3>
      {code ? (
        <p className="m-0 text-[11.5px] text-ink-3 leading-[1.45]">Its className is written as code, so its classes change through the agent: the fields below set its style instead.</p>
      ) : classes === null ? (
        <p className="m-0 text-[11.5px] text-ink-3">Reading its classes…</p>
      ) : (
        <>
          {classes.length > 0 ? (
            <ul aria-label="Classes" className="m-0 p-0 list-none flex flex-wrap gap-1">
              {classes.map((c) => (
                <li key={c} className="h-[22px] pl-1.5 pr-0.5 rounded-[4px] border border-line-3 bg-card flex items-center gap-0.5 font-mono text-[11px] text-ink max-w-full">
                  <span className="truncate" title={c}>
                    {c}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove the class ${c}`}
                    title={`Remove ${c}`}
                    disabled={disabled}
                    onClick={() => onChange(c, false)}
                    className="w-[18px] h-[18px] shrink-0 rounded-[3px] grid place-items-center text-ink-3 hover:text-ink hover:bg-raised disabled:opacity-60"
                  >
                    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                      <path d="M2 2l6 6M8 2l-6 6" />
                    </svg>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[11.5px] text-ink-3">No classes yet.</p>
          )}
          <form onSubmit={add} className="flex items-center gap-1.5">
            <input
              aria-label="Add a class"
              placeholder="Add a class, e.g. md:text-xl"
              list={listId}
              value={draft}
              disabled={disabled}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              onChange={(e) => setDraft(e.target.value)}
              className={cn('flex-1 min-w-0 h-7 px-2 rounded-md border bg-chrome font-mono text-[11.5px] text-ink placeholder:text-ink-4 outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-60', value && !valid ? 'border-bad' : 'border-line-3')}
            />
            <datalist id={listId}>
              {options.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
            <button type="submit" disabled={!valid || disabled} className="h-7 px-2 rounded-md border border-line-3 text-[11.5px] text-ink-2 hover:bg-raised disabled:opacity-60">
              Add
            </button>
          </form>
        </>
      )}
    </section>
  );
}
