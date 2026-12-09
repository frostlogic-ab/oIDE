/**
 * Colour swatches in rendered Markdown (markdown.ts): every `#RGB`, `#RGBA`, `#RRGGBB`,
 * `#RRGGBBAA`, `rgb()`/`rgba()` and `hsl()`/`hsla()` value in text, inline code and table cells
 * gets a small square of its colour before it. Never inside `<pre>` (fenced code stays code) or a
 * link, and not an issue number (`#123`, `#1234`; `#000` is black) or an anchor-like `#fix-this`.
 *
 * The pass runs on the HTML DOMPurify already sanitised. The swatch's only style is
 * `--oide-swatch:#rrggbbaa`, built from the parsed channel numbers (never from the text), so no
 * document text reaches `style`. The value itself stays as text (selectable, copyable); the swatch
 * is `aria-hidden` with the value as its title. Styled in styles/app.css (`.oide-md-swatch`).
 */
import { toast } from '../stores/ui';

/** A parsed colour: channels 0-255 (integers), alpha 0-1. */
export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

// Hex: 3, 4, 6 or 8 digits, not glued to a word before it (`abc#fff`, an entity `&#123;`, a path
// `/a#b`) or after it (`#fix-this`, `#abcde`).
const HEX_SRC = String.raw`(?<![\w&#/])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])`;
const FN_SRC = String.raw`(?<![\w-])(?:rgba?|hsla?)\([^()\n]{1,80}\)`;
const COLOUR = new RegExp(`${HEX_SRC}|${FN_SRC}`, 'gi');
/** A cheap test before parsing the HTML: could this text hold a colour at all? */
const CANDIDATE = /#[0-9a-f]{3}|(?:rgb|hsl)a?\(/i;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const NUM = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(%|deg|grad|rad|turn)?$/i;

function num(token: string): { n: number; unit: string } | null {
  const m = NUM.exec(token.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? { n, unit: (m[2] ?? '').toLowerCase() } : null;
}

/** An alpha token: `0.5`, `50%`. */
function alpha(token: string | undefined): number | null {
  if (token === undefined) return 1;
  const v = num(token);
  if (!v || (v.unit && v.unit !== '%')) return null;
  return clamp(v.unit === '%' ? v.n / 100 : v.n, 0, 1);
}

/** The arguments of `rgb(...)` / `hsl(...)`: comma syntax or space syntax with `/ alpha`. */
function args(body: string): { parts: string[]; a: string | undefined } | null {
  const text = body.trim();
  if (text.includes(',')) {
    const parts = text.split(',').map((s) => s.trim());
    if (parts.length < 3 || parts.length > 4 || parts.some((p) => !p)) return null;
    return { parts: parts.slice(0, 3), a: parts[3] };
  }
  const [main, a, ...rest] = text.split('/');
  if (rest.length || main === undefined) return null;
  const parts = main.trim().split(/\s+/);
  if (parts.length !== 3 || (a !== undefined && !a.trim())) return null;
  return { parts, a: a?.trim() };
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  // CSS Color 4 reference conversion.
  const f = (k: number) => {
    const t = (k + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(t - 3, 9 - t, 1));
  };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** Parses one colour value as the swatch pass finds it; null when it is not a valid colour. */
export function parseColour(value: string): Rgba | null {
  const v = value.trim();
  if (v.startsWith('#')) {
    let hex = v.slice(1);
    if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return null;
    // `#123` and `#1234` are issue and PR numbers, not colours; one with a leading zero (`#000`) is.
    if (hex.length <= 4 && /^[1-9]\d*$/.test(hex)) return null;
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join('');
    const byte = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    return { r: byte(0), g: byte(2), b: byte(4), a: hex.length === 8 ? byte(6) / 255 : 1 };
  }
  const m = /^(rgba?|hsla?)\(([^()]*)\)$/i.exec(v);
  if (!m) return null;
  const parsed = args(m[2] ?? '');
  if (!parsed) return null;
  const a = alpha(parsed.a);
  if (a === null) return null;
  const [p0, p1, p2] = parsed.parts.map(num);
  if (!p0 || !p1 || !p2) return null;
  let rgb: [number, number, number];
  if (m[1]!.toLowerCase().startsWith('rgb')) {
    const channel = (c: { n: number; unit: string }) => (c.unit === '%' ? (c.n * 255) / 100 : c.unit ? NaN : c.n);
    rgb = [channel(p0), channel(p1), channel(p2)];
  } else {
    const turns: Record<string, number> = { '': 360, deg: 360, grad: 400, rad: 2 * Math.PI, turn: 1 };
    const perTurn = turns[p0.unit];
    if (perTurn === undefined || (p1.unit && p1.unit !== '%') || (p2.unit && p2.unit !== '%')) return null;
    const h = (((p0.n / perTurn) * 360) % 360 + 360) % 360;
    rgb = hslToRgb(h, clamp(p1.n, 0, 100) / 100, clamp(p2.n, 0, 100) / 100);
  }
  if (rgb.some((c) => !Number.isFinite(c))) return null;
  const [r, g, b] = rgb.map((c) => Math.round(clamp(c, 0, 255))) as [number, number, number];
  return { r, g, b, a };
}

/** `#rrggbb`, or `#rrggbbaa` when the colour is not opaque: hex digits only, safe for `style`. */
export function colourHex({ r, g, b, a }: Rgba): string {
  const h = (n: number) => n.toString(16).padStart(2, '0');
  const alphaByte = Math.round(clamp(a, 0, 1) * 255);
  return `#${h(r)}${h(g)}${h(b)}${alphaByte < 255 ? h(alphaByte) : ''}`;
}

/** Elements whose text never gets a swatch: code blocks, links, and anything not prose. */
const SKIP = 'pre, a, script, style, textarea, svg, math';

function swatch(doc: Document, value: string, colour: Rgba): HTMLSpanElement {
  const span = doc.createElement('span');
  span.className = colour.a < 1 ? 'oide-md-swatch oide-md-swatch-alpha' : 'oide-md-swatch';
  span.setAttribute('aria-hidden', 'true');
  span.setAttribute('title', value);
  span.setAttribute('data-colour', value);
  span.setAttribute('style', `--oide-swatch:${colourHex(colour)}`);
  return span;
}

/**
 * Adds a swatch before every colour value in already-sanitised HTML. Returns the HTML unchanged
 * when there is none.
 */
export function addColourSwatches(html: string): string {
  if (!CANDIDATE.test(html) || typeof document === 'undefined') return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest(SKIP)) continue;
    if (CANDIDATE.test(n.nodeValue ?? '')) texts.push(n as Text);
  }
  let changed = false;
  for (const node of texts) {
    const text = node.nodeValue ?? '';
    const out = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(COLOUR)) {
      const colour = parseColour(m[0]);
      if (!colour) continue;
      const at = m.index;
      if (at > last) out.append(text.slice(last, at));
      out.append(swatch(document, m[0], colour), m[0]);
      last = at + m[0].length;
    }
    if (last === 0) continue;
    if (last < text.length) out.append(text.slice(last));
    node.replaceWith(out);
    changed = true;
  }
  return changed ? tpl.innerHTML : html;
}

/**
 * Click handler for a rendered Markdown view: a click on a swatch copies its value and says so.
 * Returns true when the click was on a swatch. A fake one (raw HTML with any `data-colour`) copies nothing.
 */
export function copySwatchOnClick(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target.closest<HTMLElement>('.oide-md-swatch') : null;
  const value = el?.dataset.colour;
  // Raw HTML in a document can fake a swatch: copy only what parses as a colour.
  if (!value || !parseColour(value)) return false;
  void navigator.clipboard.writeText(value).then(
    () => toast(`Copied ${value}`, 'success', { key: 'md-swatch-copy' }),
    () => toast(`Could not copy ${value}`, 'error', { key: 'md-swatch-copy' }),
  );
  return true;
}
