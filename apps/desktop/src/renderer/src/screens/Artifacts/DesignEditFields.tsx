/**
 * The Design panel's editable fields (DesignEditor.tsx), as a Figma user expects them:
 * - NumberField: arrow keys step by 1 (Shift: 10), Enter or leaving the field applies, Esc puts the
 *   value back; dragging on the label scrubs (a live preview while dragging, one edit on release).
 * - ColourField: the system colour picker, a hex field, an opacity in % (optional) and the page's
 *   colours as swatches.
 * - AlignGrid: auto layout's align and justify as a 3×3 grid.
 * - SpacingBox: margin and padding per side, as a box; Alt while applying sets all four sides.
 * Every field shows a value the frame reported (a string) and hands back a CSS value; the caller
 * checks it against main's rules before it goes anywhere. When the caller refuses it (`onCommit`
 * returns why), the field puts its last good value back and says why under it (FieldError).
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { cn } from '@oide/ui';
import { cssHex } from './designInspect';

const INPUT = 'h-7 touch:min-h-11 min-w-0 rounded-md border border-line-3 bg-chrome text-ink text-[12px] font-mono px-1.5 outline-none focus:border-accent disabled:opacity-60';

/** A CSS length or number as a number and its unit (`16px` → 16, 'px'; `1.5` → 1.5, ''); null for keywords. */
export function splitNumber(v: string | undefined): { n: number; unit: string } | null {
  const m = /^\s*(-?\d*\.?\d+)\s*([a-z%]*)\s*$/i.exec(v ?? '');
  return m ? { n: Number(m[1]), unit: m[2]!.toLowerCase() } : null;
}
const round = (n: number) => Math.round(n * 100) / 100;

/** What `onCommit` returns: why the value was refused (the field shows it), or nothing when it was taken. */
export type CommitResult = string | null | undefined | void;

/** Why a typed value was refused, under its field (it does not move the fields around it). */
function FieldError({ id, message }: { id: string; message: string | null }) {
  if (!message) return null;
  return (
    <span id={id} role="alert" className="absolute left-0 top-full z-10 mt-1 w-max max-w-[240px] rounded-md border border-bad-line bg-card px-2 py-1 text-[11px] leading-[1.4] text-bad font-sans shadow-md">
      {message}
    </span>
  );
}

export interface NumberFieldProps {
  /** Short visible label (W, Gap, Size); the drag handle. */
  label: ReactNode;
  /** Keep the label for screen readers only (the spacing box's sides: no room). */
  hideLabel?: boolean;
  /** The field's accessible name. */
  name: string;
  /** The current CSS value (`16px`, `1.5`, `normal`). */
  value: string;
  /** The unit a bare number gets (px by default; '' for unitless). */
  unit?: string;
  min?: number;
  max?: number;
  /** Scrubbing and arrow keys move by this much. */
  step?: number;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  /** Apply a value (an edit). `alt`: Alt was held (Spacing: every side). Returns why it was refused, if it was. */
  onCommit: (value: string, opts: { alt: boolean }) => CommitResult;
  /** While dragging the label: show this value, not an edit yet. */
  onPreview?: (value: string) => void;
}

export function NumberField({ label, hideLabel, name, value, unit = 'px', min, max, step = 1, disabled, className, inputClassName, onCommit, onPreview }: NumberFieldProps) {
  const id = useId();
  const errId = useId();
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const editing = useRef(false);
  const alt = useRef(false);
  /** The last value handed out, so Enter and then leaving the field make one edit, not two. */
  const sent = useRef<string | null>(null);
  useEffect(() => {
    sent.current = null;
    if (!editing.current) setText(value);
  }, [value]);
  const send = (v: string, a: boolean) => {
    if (v === sent.current) return;
    sent.current = v;
    const why = onCommit(v, { alt: a });
    if (typeof why === 'string' && why) {
      // Refused: the last good value again, and why on the field; the same text can be tried again.
      sent.current = null;
      editing.current = false;
      setText(value);
      setError(why);
    } else setError(null);
  };
  const parsed = splitNumber(value);
  const clamp = (n: number) => round(Math.max(min ?? -Infinity, Math.min(max ?? Infinity, n)));
  // The current value's unit, else the field's (a bare number in a px field is px).
  const fmt = (n: number) => `${clamp(n)}${parsed?.unit || unit}`;
  /** What the typed text means: a bare number gets the unit, anything else goes as written. */
  const resolve = (t: string): string | null => {
    const s = t.trim();
    if (!s) return null;
    const num = splitNumber(s);
    if (num && !num.unit) return `${clamp(num.n)}${parsed?.unit || unit}`;
    return s;
  };
  const commit = () => {
    editing.current = false;
    const v = resolve(text);
    if (v === null || v === value) return setText(value);
    send(v, alt.current);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    alt.current = e.altKey;
    if (e.key === 'Enter') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      editing.current = false;
      setText(value);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const cur = splitNumber(text) ?? parsed;
      if (!cur) return;
      e.preventDefault();
      const next = fmt(cur.n + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
      editing.current = false;
      setText(next);
      send(next, e.altKey);
    }
  };

  // Drag on the label: 1 step per 2 px, Shift for 10.
  const drag = useRef<{ x: number; n: number; last: string | null } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLLabelElement>) => {
    // By finger the label only focuses its field: a drag there scrolls the panel.
    if (disabled || !parsed || e.button !== 0 || e.pointerType === 'touch') return;
    e.preventDefault();
    drag.current = { x: e.clientX, n: parsed.n, last: null };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLLabelElement>) => {
    const d = drag.current;
    if (!d) return;
    const v = fmt(d.n + Math.round((e.clientX - d.x) / 2) * step * (e.shiftKey ? 10 : 1));
    if (v === d.last) return;
    d.last = v;
    setText(v);
    onPreview?.(v);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLLabelElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.last && d.last !== value) send(d.last, e.altKey);
    else document.getElementById(id)?.focus();
  };

  return (
    <div className={cn('relative flex items-center gap-1 min-w-0', className)}>
      <label
        htmlFor={id}
        title={parsed && !disabled ? `${name}: drag to change` : name}
        className={cn(hideLabel ? 'sr-only' : 'shrink-0 text-[11.5px] text-ink-3 select-none min-w-[14px]', !hideLabel && parsed && !disabled && 'cursor-ew-resize')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
      >
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        aria-label={name}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        spellCheck={false}
        autoComplete="off"
        disabled={disabled}
        value={text}
        onChange={(e) => {
          editing.current = true;
          setError(null);
          setText(e.target.value);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => (alt.current = e.altKey)}
        onBlur={commit}
        className={cn(INPUT, 'w-full', error && '!border-bad', inputClassName)}
      />
      <FieldError id={errId} message={error} />
    </div>
  );
}

/** A text field that applies on Enter or when left (Esc puts the value back; a refused value too, saying why). */
export function TextValueField({ name, value, disabled, list, placeholder, onCommit, className }: { name: string; value: string; disabled?: boolean; list?: string; placeholder?: string; onCommit: (value: string) => CommitResult; className?: string }) {
  const errId = useId();
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  const editing = useRef(false);
  const sent = useRef<string | null>(null);
  useEffect(() => {
    sent.current = null;
    if (!editing.current) setText(value);
  }, [value]);
  const commit = () => {
    editing.current = false;
    const t = text.trim();
    if (t === value.trim() || t === sent.current) return;
    sent.current = t;
    const why = onCommit(t);
    if (typeof why === 'string' && why) {
      sent.current = null;
      setText(value);
      setError(why);
    } else setError(null);
  };
  return (
    <span className="relative flex min-w-0 flex-1 w-full">
    <input
      type="text"
      aria-label={name}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? errId : undefined}
      spellCheck={false}
      autoComplete="off"
      list={list}
      placeholder={placeholder}
      disabled={disabled}
      value={text}
      onChange={(e) => {
        editing.current = true;
        setError(null);
        setText(e.target.value);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          editing.current = false;
          setError(null);
          setText(value);
        }
      }}
      onBlur={commit}
      className={cn(INPUT, 'w-full', error && '!border-bad', className)}
    />
    <FieldError id={errId} message={error} />
    </span>
  );
}

/** A native select styled like the fields. */
export function SelectField({ name, value, options, disabled, onChange, className }: { name: string; value: string; options: ReadonlyArray<{ value: string; label: string }>; disabled?: boolean; onChange: (value: string) => void; className?: string }) {
  const known = options.some((o) => o.value === value);
  return (
    <select aria-label={name} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={cn(INPUT, 'pr-1 font-sans', className)}>
      {!known && <option value={value}>{value || '—'}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** Buttons where one is chosen (text align, direction), as a radio group. */
export function ChoiceButtons<T extends string>({ name, value, options, disabled, onChange }: { name: string; value: T | undefined; options: ReadonlyArray<{ value: T; label: string; icon?: ReactNode }>; disabled?: boolean; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={name} className="flex gap-1 flex-wrap">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.icon ? o.label : undefined}
          title={o.label}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-7 min-w-7 touch:min-h-11 touch:min-w-11 px-1.5 rounded-md border text-[11.5px] flex items-center justify-center gap-1 disabled:opacity-60',
            value === o.value ? 'border-accent bg-selected text-ink' : 'border-line-3 text-ink-2 hover:bg-raised',
          )}
        >
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
}

const hexPart = (h: string) => h.slice(0, 7);
const alphaOf = (h: string | null) => (h && h.length === 9 ? Math.round((parseInt(h.slice(7), 16) / 255) * 100) : 100);
const withAlpha = (rgb: string, pct: number) => (pct >= 100 ? rgb.toUpperCase() : `${rgb.toUpperCase()}${Math.round((Math.max(0, pct) / 100) * 255).toString(16).padStart(2, '0').toUpperCase()}`);

export interface ColourFieldProps {
  name: string;
  /** The computed colour (`rgb(…)`), or undefined / transparent for none. */
  value: string | undefined;
  /** Offer an opacity field (Fill). */
  alpha?: boolean;
  /** The page's colours (`#RRGGBB`), offered as swatches. */
  swatches?: readonly string[];
  /** The design's variables that hold this colour (Styles), named first. */
  vars?: readonly string[];
  /** The design's colour variables, offered as swatches that write `var(--name)`. */
  colourVars?: ReadonlyArray<{ name: string; hex: string }>;
  disabled?: boolean;
  /** A colour (`#RRGGBB[AA]`, or `var(--name)` from a variable's swatch); returns why it was refused, if it was. */
  onCommit: (colour: string) => CommitResult;
  onPreview?: (hex: string) => void;
  /** A variable's swatch was used (telemetry). */
  onVariable?: () => void;
}

export function ColourField({ name, value, alpha, swatches = [], vars = [], colourVars = [], disabled, onCommit, onPreview, onVariable }: ColourFieldProps) {
  const [swatchError, setSwatchError] = useState<string | null>(null);
  const swatchErrId = useId();
  const pick = (v: string) => {
    const why = onCommit(v);
    setSwatchError(typeof why === 'string' && why ? why : null);
    return why;
  };
  const hex = cssHex(value);
  const rgb = hex ? hexPart(hex) : '#000000';
  const pct = alphaOf(hex);
  const picker = useRef<HTMLInputElement>(null);
  const latest = useRef<string | null>(null);
  // The picker's `input` is a preview; its `change` (the dialog closed) is the edit.
  useEffect(() => {
    const el = picker.current;
    if (!el) return;
    const onChange = () => {
      const v = latest.current;
      latest.current = null;
      if (v && v !== hex) onCommit(v);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [hex, onCommit]);
  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      {vars.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {vars.slice(0, 3).map((v) => (
            <span key={v} className="h-[18px] px-1 rounded-[4px] border border-line-3 bg-card font-mono text-[11px] text-link" title={`The variable ${v} holds this colour`}>
              var({v})
            </span>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5 min-w-0">
        <input
          ref={picker}
          type="color"
          aria-label={`${name}: pick a colour`}
          disabled={disabled}
          value={rgb.toLowerCase()}
          onChange={(e) => {
            const v = withAlpha(e.target.value, pct);
            latest.current = v;
            onPreview?.(v);
          }}
          className="w-7 h-7 touch:w-11 touch:h-11 shrink-0 rounded-md border border-line-3 bg-chrome p-0.5 cursor-pointer disabled:opacity-60"
        />
        <TextValueField
          name={`${name}: hex`}
          value={hex ? hexPart(hex) : ''}
          placeholder="None"
          disabled={disabled}
          onCommit={(t) => {
            if (!t) return 'Use a hex colour like #1E2430.';
            const h = cssHex(t.startsWith('#') ? t : `#${t}`);
            if (!h) return 'Use a hex colour like #1E2430 (or #1E2430CC with opacity).';
            return onCommit(withAlpha(hexPart(h), h.length === 9 ? alphaOf(h) : pct));
          }}
        />
        {alpha && (
          <NumberField
            className="w-[76px] touch:w-[92px] shrink-0"
            label="%"
            name={`${name}: opacity`}
            value={`${pct}%`}
            unit="%"
            min={0}
            max={100}
            disabled={disabled}
            onCommit={(v) => {
              const n = splitNumber(v);
              if (!n || (n.unit && n.unit !== '%')) return 'Use a percentage from 0 to 100.';
              return onCommit(withAlpha(rgb, n.n));
            }}
          />
        )}
      </div>
      {colourVars.length > 0 && (
        <div role="group" aria-label={`${name}: the design's colour variables`} className="flex flex-wrap gap-1">
          {colourVars.slice(0, 16).map((v) => {
            const on = vars.includes(v.name);
            return (
              <button
                key={v.name}
                type="button"
                aria-label={`Use var(${v.name}), ${v.hex}`}
                aria-pressed={on}
                title={`var(${v.name}): ${v.hex}`}
                disabled={disabled}
                onClick={() => {
                  if (!pick(`var(${v.name})`)) onVariable?.();
                }}
                className={cn('h-[18px] touch:h-11 pl-0.5 pr-1 touch:px-2 rounded-[4px] border border-line-3 bg-card inline-flex items-center gap-1 font-mono text-[10.5px] text-link max-w-[120px] disabled:opacity-60 hover:bg-raised', on && 'ring-2 ring-accent')}
              >
                <span aria-hidden className="w-3 h-3 shrink-0 rounded-[3px] border border-line-3" style={{ background: v.hex }} />
                <span className="truncate">{v.name}</span>
              </button>
            );
          })}
        </div>
      )}
      {swatches.length > 0 && (
        <div role="group" aria-label={`${name}: the page's colours`} className="flex flex-wrap gap-1">
          {swatches.slice(0, 16).map((s) => (
            <button
              key={s}
              type="button"
              aria-label={`Use ${s}`}
              title={s}
              disabled={disabled}
              onClick={() => pick(s)}
              className={cn('w-[18px] h-[18px] touch:w-11 touch:h-11 rounded-[4px] border border-line-3 disabled:opacity-60', hex && hexPart(hex) === hexPart(s) && 'ring-2 ring-accent')}
              style={{ background: s }}
            />
          ))}
        </div>
      )}
      {swatchError && (
        <span id={swatchErrId} role="alert" className="text-[11px] leading-[1.4] text-bad">
          {swatchError}
        </span>
      )}
    </div>
  );
}

type Pos = 'start' | 'center' | 'end';
const POS: readonly Pos[] = ['start', 'center', 'end'];
const posOf = (v: string | undefined): Pos | null => {
  if (!v) return null;
  if (/^(flex-start|start|left|self-start)$/.test(v)) return 'start';
  if (v === 'center') return 'center';
  if (/^(flex-end|end|right|self-end)$/.test(v)) return 'end';
  return null;
};
const cssPos = (p: Pos) => (p === 'center' ? 'center' : `flex-${p}`);
const ROW_NAMES = ['top', 'middle', 'bottom'];
const COL_NAMES = ['left', 'centre', 'right'];

/**
 * Auto layout's alignment as Figma draws it: 3×3, columns left to right and rows top to bottom. In a
 * row, the columns are `justify-content` and the rows `align-items`; in a column, the other way round.
 */
export function AlignGrid({ direction, justify, align, disabled, onPick }: { direction: string | undefined; justify: string | undefined; align: string | undefined; disabled?: boolean; onPick: (justify: string, align: string) => void }) {
  const column = !!direction && direction.startsWith('column');
  const j = posOf(justify);
  const a = posOf(align);
  return (
    <div role="group" aria-label="Alignment" className="grid grid-cols-3 gap-0.5 w-[84px] touch:w-[146px] p-1 rounded-md border border-line-3 bg-chrome">
      {POS.map((y, yi) =>
        POS.map((x, xi) => {
          const on = column ? a === x && j === y : j === x && a === y;
          return (
            <button
              key={`${y}${x}`}
              type="button"
              aria-pressed={on}
              aria-label={`Align ${ROW_NAMES[yi]} ${COL_NAMES[xi]}`}
              title={`Align ${ROW_NAMES[yi]} ${COL_NAMES[xi]}`}
              disabled={disabled}
              onClick={() => (column ? onPick(cssPos(y), cssPos(x)) : onPick(cssPos(x), cssPos(y)))}
              className={cn('h-[22px] touch:h-11 rounded-[4px] flex items-center justify-center hover:bg-raised disabled:opacity-60', on && 'bg-selected')}
            >
              <span aria-hidden className={cn('block rounded-full', on ? 'w-2 h-2 bg-accent' : 'w-1 h-1 bg-ink-4')} />
            </button>
          );
        }),
      )}
    </div>
  );
}

type Sides = { top: number; right: number; bottom: number; left: number };
export type Side = 'top' | 'right' | 'bottom' | 'left';

/**
 * Margin › padding › content as a box, each side a small field. Alt held while applying a side sets
 * all four (`onCommit` gets `side: 'all'`).
 */
export function SpacingBox({
  margin,
  padding,
  content,
  disabled,
  onCommit,
  changed,
}: {
  margin: Sides;
  padding: Sides;
  content: string;
  disabled?: boolean;
  onCommit: (box: 'margin' | 'padding', side: Side | 'all', value: string) => CommitResult;
  /** Whether a side has a pending edit (its field is marked). */
  changed?: (box: 'margin' | 'padding', side: Side) => boolean;
}) {
  const field = (box: 'margin' | 'padding', s: Sides, side: Side) => (
    <NumberField
      label={`${box} ${side}`}
      hideLabel
      name={`${box === 'margin' ? 'Margin' : 'Padding'} ${side} (Alt: all sides)`}
      value={String(round(s[side]))}
      disabled={disabled}
      className="w-[38px] touch:w-[52px] gap-0"
      inputClassName={cn('h-6 text-center px-0 text-[11px]', changed?.(box, side) && 'border-accent text-accent')}
      onCommit={(v, { alt }) => onCommit(box, alt ? 'all' : side, v)}
    />
  );
  const ring = (box: 'margin' | 'padding', s: Sides, cls: string, inner: ReactNode) => (
    <div className={cn('relative min-w-0 rounded-[6px] border px-0.5 pt-3.5 pb-0.5 grid grid-cols-[auto_minmax(0,1fr)_auto] grid-rows-[auto_1fr_auto] items-center justify-items-center gap-0.5', cls)}>
      <span className="absolute left-1.5 top-0.5 text-[10px] leading-3 text-ink-3 pointer-events-none">{box}</span>
      <span />
      {field(box, s, 'top')}
      <span />
      {field(box, s, 'left')}
      {inner}
      {field(box, s, 'right')}
      <span />
      {field(box, s, 'bottom')}
      <span />
    </div>
  );
  return (
    <div role="group" aria-label="Margin and padding" className="text-ink-2">
      {ring('margin', margin, 'border-dashed border-line-3', ring('padding', padding, 'border-line-3 bg-raised w-full', <div className="max-w-full truncate rounded-[4px] bg-selected px-1 py-0.5 font-mono text-[10px] text-ink" title={content}>{content}</div>))}
    </div>
  );
}

/** Radius per corner (top-left, top-right, bottom-right, bottom-left) from a computed `border-radius`. */
export function cornersOf(radius: string | undefined): [number, number, number, number] {
  const first = (radius ?? '').split('/')[0]!.trim();
  const parts = first.split(/\s+/).map((p) => splitNumber(p)?.n ?? 0);
  const [a = 0, b = a, c = a, d = b] = parts;
  return [a, b, c, d];
}
