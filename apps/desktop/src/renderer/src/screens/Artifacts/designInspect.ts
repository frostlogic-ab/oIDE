/**
 * The Design panel's arithmetic (DesignPanel.tsx): reading the computed values the preview's Select
 * tool reports (`oide-selected`, PreviewSelected in @oide/protocol) into hex colours, box shorthands,
 * the selection's CSS (Copy CSS) and its closest Tailwind classes (Copy as Tailwind, best effort).
 * Every input is an untrusted string from the frame: it is parsed, never applied.
 */
import type { PreviewSelected } from '@oide/protocol';

type Sides = { top: number; right: number; bottom: number; left: number };

const round = (n: number) => Math.round(n * 100) / 100;
const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();

/**
 * `rgb(122, 162, 247)` / `rgba(0, 0, 0, 0.2)` / `rgb(0 0 0 / 20%)` / `#7aa2f7` as `#7AA2F7` (with an
 * alpha byte when not opaque). Null for anything else (named colours, `color(…)`, `oklch(…)`).
 */
export function cssHex(value: string | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  const h = /^#([0-9a-f]{3,8})$/i.exec(v)?.[1];
  if (h && [3, 4, 6, 8].includes(h.length)) {
    const full = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
    return `#${full.toUpperCase()}`;
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(v);
  if (!m) return null;
  let a = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  if (!Number.isFinite(a)) a = 1;
  a = Math.max(0, Math.min(1, a));
  return `#${hex2(Number(m[1]))}${hex2(Number(m[2]))}${hex2(Number(m[3]))}${a < 1 ? hex2(a * 255) : ''}`;
}

/** A colour that paints nothing (`transparent`, zero alpha). */
export function isTransparent(value: string | undefined): boolean {
  if (!value) return true;
  if (/^transparent$/i.test(value.trim())) return true;
  const h = cssHex(value);
  return h !== null && h.length === 9 && h.endsWith('00');
}

/** A colour as the panel shows it: its hex, else the computed string. */
export function colourLabel(value: string | undefined): string {
  return cssHex(value) ?? value ?? '';
}

const px = (n: number) => (n === 0 ? '0' : `${round(n)}px`);

/** CSS shorthand for four sides (`8px 16px`), or null when all are zero. */
export function sidesShorthand(s: Sides): string | null {
  if (!s.top && !s.right && !s.bottom && !s.left) return null;
  const [t, r, b, l] = [px(s.top), px(s.right), px(s.bottom), px(s.left)];
  if (t === r && r === b && b === l) return t;
  if (t === b && r === l) return `${t} ${r}`;
  if (r === l) return `${t} ${r} ${b}`;
  return `${t} ${r} ${b} ${l}`;
}

const isFlex = (d: string | undefined) => !!d && /flex/.test(d);
const isGrid = (d: string | undefined) => !!d && /grid/.test(d);
const set = (v: string | undefined, ...defaults: string[]): v is string => !!v && !defaults.includes(v);

/** The size of the selection in CSS pixels, as "320 × 48". */
export function sizeLabel(sel: Pick<PreviewSelected, 'rect'>): string {
  return `${round(sel.rect.w)} × ${round(sel.rect.h)}`;
}

/** The selection's border, when it draws one: widths, style and colour. */
export function borderOf(sel: PreviewSelected): { widths: Sides; uniform: boolean; style: string; colour: string } | null {
  const w = sel.box.border;
  const style = sel.style.borderStyle ?? '';
  if ((!w.top && !w.right && !w.bottom && !w.left) || !style || /^(none|hidden)$/.test(style)) return null;
  return { widths: w, uniform: w.top === w.right && w.right === w.bottom && w.bottom === w.left, style, colour: colourLabel(sel.style.borderColor) };
}

/** The selection's CSS declarations (property, value), non-default values only, colours in hex. */
export function selectionDeclarations(sel: PreviewSelected): Array<[string, string]> {
  const s = sel.style;
  const out: Array<[string, string]> = [];
  const add = (prop: string, value: string | null | undefined) => {
    if (value) out.push([prop, value]);
  };
  add('width', px(sel.rect.w));
  add('height', px(sel.rect.h));
  if (set(s.display, 'block', 'inline')) add('display', s.display);
  if (set(s.position, 'static')) add('position', s.position);
  if (isFlex(s.display)) {
    if (set(s.flexDirection, 'row')) add('flex-direction', s.flexDirection);
    if (set(s.flexWrap, 'nowrap')) add('flex-wrap', s.flexWrap);
  }
  if (isGrid(s.display)) {
    if (set(s.gridTemplateColumns, 'none')) add('grid-template-columns', s.gridTemplateColumns);
    if (set(s.gridTemplateRows, 'none')) add('grid-template-rows', s.gridTemplateRows);
  }
  if (isFlex(s.display) || isGrid(s.display)) {
    if (set(s.justifyContent, 'normal')) add('justify-content', s.justifyContent);
    if (set(s.alignItems, 'normal')) add('align-items', s.alignItems);
    const gap = gapOf(sel);
    if (gap) add('gap', gap.row === gap.column ? gap.row : `${gap.row} ${gap.column}`);
  }
  add('padding', sidesShorthand(sel.box.padding));
  add('margin', sidesShorthand(sel.box.margin));
  if (sel.text) {
    add('font-family', s.fontFamily);
    add('font-size', s.fontSize);
    if (set(s.fontWeight, '400', 'normal')) add('font-weight', s.fontWeight);
    if (set(s.lineHeight, 'normal')) add('line-height', s.lineHeight);
    if (set(s.letterSpacing, 'normal', '0px')) add('letter-spacing', s.letterSpacing);
    if (set(s.textAlign, 'start')) add('text-align', s.textAlign);
    add('color', colourLabel(s.color));
  }
  if (!isTransparent(s.backgroundColor)) add('background-color', colourLabel(s.backgroundColor));
  add('background-image', s.backgroundImage);
  const border = borderOf(sel);
  if (border) {
    if (border.uniform) add('border', `${px(border.widths.top)} ${border.style} ${border.colour}`.trim());
    else {
      add('border-width', sidesShorthand(border.widths));
      add('border-style', border.style);
      add('border-color', border.colour);
    }
  }
  if (set(s.borderRadius, '0px', '0')) add('border-radius', s.borderRadius);
  if (set(s.boxShadow, 'none')) add('box-shadow', s.boxShadow);
  if (set(s.opacity, '1')) add('opacity', s.opacity);
  return out;
}

/** The row and column gap of a flex or grid container, or null when there is none. */
export function gapOf(sel: PreviewSelected): { row: string; column: string } | null {
  const none = (v: string | undefined) => !v || v === 'normal' || v === '0px';
  const { rowGap, columnGap } = sel.style;
  if (none(rowGap) && none(columnGap)) return null;
  return { row: none(rowGap) ? '0' : rowGap!, column: none(columnGap) ? '0' : columnGap! };
}

/** Copy CSS: a comment naming the element, then one declaration per line. */
export function selectionCss(sel: PreviewSelected): string {
  return [`/* ${sel.selector.replace(/\*\//g, '* /')} */`, ...selectionDeclarations(sel).map(([p, v]) => `${p}: ${v};`)].join('\n');
}

// ------------------------------------------------------------------ Tailwind (best effort)

/** Tailwind's default spacing scale (in units of 4px). */
const SPACING = new Set([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96]);
const arb = (v: string) => `[${v.replace(/,\s+/g, ',').replace(/\s+/g, '_')}]`;
/** `4` for 16px, `[13px]` off the scale; negative values get a leading `-` on the class. */
function space(prefix: string, n: number): string {
  const neg = n < 0 ? '-' : '';
  const a = Math.abs(round(n));
  const unit = a / 4;
  return `${neg}${prefix}-${SPACING.has(unit) ? String(unit) : `[${a}px]`}`;
}
const pxOf = (v: string | undefined): number | null => {
  const m = /^(-?[\d.]+)px$/.exec(v ?? '');
  return m ? Number(m[1]) : null;
};

function sideClasses(p: 'p' | 'm', s: Sides): string[] {
  if (!s.top && !s.right && !s.bottom && !s.left) return [];
  if (s.top === s.right && s.right === s.bottom && s.bottom === s.left) return [space(p, s.top)];
  if (s.top === s.bottom && s.left === s.right) return [space(`${p}x`, s.left), space(`${p}y`, s.top)].filter((c) => !/-0$/.test(c));
  return (
    [
      [`${p}t`, s.top],
      [`${p}r`, s.right],
      [`${p}b`, s.bottom],
      [`${p}l`, s.left],
    ] as const
  )
    .filter(([, v]) => v !== 0)
    .map(([k, v]) => space(k, v));
}

const FONT_SIZES: Record<number, string> = { 12: 'xs', 14: 'sm', 16: 'base', 18: 'lg', 20: 'xl', 24: '2xl', 30: '3xl', 36: '4xl', 48: '5xl', 60: '6xl', 72: '7xl', 96: '8xl', 128: '9xl' };
const FONT_WEIGHTS: Record<string, string> = { '100': 'thin', '200': 'extralight', '300': 'light', '500': 'medium', '600': 'semibold', '700': 'bold', '800': 'extrabold', '900': 'black' };
const LEADING: Record<number, string> = { 12: '3', 16: '4', 20: '5', 24: '6', 28: '7', 32: '8', 36: '9', 40: '10' };
const RADII: Record<number, string> = { 2: 'rounded-sm', 4: 'rounded', 6: 'rounded-md', 8: 'rounded-lg', 12: 'rounded-xl', 16: 'rounded-2xl', 24: 'rounded-3xl' };
const BORDER_W: Record<number, string> = { 1: 'border', 2: 'border-2', 4: 'border-4', 8: 'border-8' };
const DISPLAY: Record<string, string> = { flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid', 'inline-block': 'inline-block', inline: 'inline', none: 'hidden', contents: 'contents' };
const DIRECTION: Record<string, string> = { column: 'flex-col', 'row-reverse': 'flex-row-reverse', 'column-reverse': 'flex-col-reverse' };
const JUSTIFY: Record<string, string> = { 'flex-start': 'start', start: 'start', center: 'center', 'flex-end': 'end', end: 'end', 'space-between': 'between', 'space-around': 'around', 'space-evenly': 'evenly' };
const ALIGN: Record<string, string> = { 'flex-start': 'start', start: 'start', center: 'center', 'flex-end': 'end', end: 'end', baseline: 'baseline', stretch: 'stretch' };

/** Copy as Tailwind: the closest default-theme classes for the selection, arbitrary values otherwise. */
export function selectionTailwind(sel: PreviewSelected): string {
  const s = sel.style;
  const c: string[] = [];
  c.push(space('w', sel.rect.w), space('h', sel.rect.h));
  if (s.display && DISPLAY[s.display]) c.push(DISPLAY[s.display]!);
  if (s.position && /^(relative|absolute|fixed|sticky)$/.test(s.position)) c.push(s.position);
  if (isFlex(s.display)) {
    if (s.flexDirection && DIRECTION[s.flexDirection]) c.push(DIRECTION[s.flexDirection]!);
    if (s.flexWrap === 'wrap') c.push('flex-wrap');
    if (s.flexWrap === 'wrap-reverse') c.push('flex-wrap-reverse');
  }
  if (isGrid(s.display)) {
    const cols = /^repeat\((\d+), minmax\(0(?:px)?, 1fr\)\)$/.exec(s.gridTemplateColumns ?? '');
    if (cols) c.push(`grid-cols-${cols[1]}`);
    else if (set(s.gridTemplateColumns, 'none')) c.push(`grid-cols-${arb(s.gridTemplateColumns)}`);
    if (set(s.gridTemplateRows, 'none')) c.push(`grid-rows-${arb(s.gridTemplateRows)}`);
  }
  if (isFlex(s.display) || isGrid(s.display)) {
    if (s.justifyContent && JUSTIFY[s.justifyContent]) c.push(`justify-${JUSTIFY[s.justifyContent]}`);
    if (s.alignItems && ALIGN[s.alignItems]) c.push(`items-${ALIGN[s.alignItems]}`);
    const gap = gapOf(sel);
    if (gap) {
      const row = pxOf(gap.row) ?? 0;
      const col = pxOf(gap.column) ?? 0;
      if (row === col) c.push(space('gap', row));
      else c.push(space('gap-x', col), space('gap-y', row));
    }
  }
  c.push(...sideClasses('p', sel.box.padding), ...sideClasses('m', sel.box.margin));
  if (sel.text) {
    const family = s.fontFamily?.split(',')[0]?.trim().replace(/^["']|["']$/g, '');
    if (family) c.push(`font-['${family.replace(/\s+/g, '_').replace(/'/g, '')}']`);
    const size = pxOf(s.fontSize);
    if (size !== null) c.push(`text-${FONT_SIZES[size] ?? `[${round(size)}px]`}`);
    if (s.fontWeight && FONT_WEIGHTS[s.fontWeight]) c.push(`font-${FONT_WEIGHTS[s.fontWeight]}`);
    const lh = pxOf(s.lineHeight);
    if (lh !== null) c.push(`leading-${LEADING[lh] ?? `[${round(lh)}px]`}`);
    else if (set(s.lineHeight, 'normal')) c.push(`leading-${arb(s.lineHeight)}`);
    if (set(s.letterSpacing, 'normal', '0px')) c.push(`tracking-${arb(s.letterSpacing)}`);
    if (s.textAlign && /^(center|right|justify|left|end)$/.test(s.textAlign)) c.push(`text-${s.textAlign}`);
    const color = cssHex(s.color);
    if (color) c.push(`text-[${color}]`);
  }
  if (!isTransparent(s.backgroundColor)) {
    const bg = cssHex(s.backgroundColor);
    if (bg) c.push(`bg-[${bg}]`);
  }
  if (s.backgroundImage) c.push(`bg-${arb(s.backgroundImage)}`);
  const border = borderOf(sel);
  if (border) {
    if (border.uniform) c.push(BORDER_W[border.widths.top] ?? `border-[${round(border.widths.top)}px]`);
    else
      for (const [k, v] of [
        ['t', border.widths.top],
        ['r', border.widths.right],
        ['b', border.widths.bottom],
        ['l', border.widths.left],
      ] as const)
        if (v) c.push(v === 1 ? `border-${k}` : `border-${k}-[${round(v)}px]`);
    if (/^(dashed|dotted|double)$/.test(border.style)) c.push(`border-${border.style}`);
    const bc = cssHex(sel.style.borderColor);
    if (bc) c.push(`border-[${bc}]`);
  }
  if (set(s.borderRadius, '0px', '0')) {
    const r = pxOf(s.borderRadius);
    c.push(r !== null && r >= 9999 ? 'rounded-full' : r !== null && RADII[r] ? RADII[r]! : `rounded-${arb(s.borderRadius)}`);
  }
  if (set(s.boxShadow, 'none')) c.push(`shadow-${arb(s.boxShadow)}`);
  if (set(s.opacity, '1')) {
    const o = Number(s.opacity);
    if (Number.isFinite(o)) c.push(Math.round(o * 100) % 5 === 0 ? `opacity-${Math.round(o * 100)}` : `opacity-[${round(o)}]`);
  }
  return c.join(' ');
}
