/**
 * Tailwind CSS in the design's own language (Design panel direct edits of React designs,
 * screen-artifacts.md › Design panel). The preview runtime styles utility classes with Tailwind v4's
 * browser build, so these are v4's default theme: the colour palette (tailwindcss 4.3 `theme.css`,
 * OKLCH), the spacing step (0.25rem), the type, radius and shadow scales.
 *
 * - `tailwindFor(prop, value)`: the class a Design panel declaration becomes (`font-size: 30px` →
 *   `text-3xl`, `background-color: #4F39F6` → `bg-indigo-600`), an arbitrary value when it is off
 *   the scale (`text-[33px]`, `bg-[#123456]`), or null when the property has no utility here (it
 *   stays an inline style).
 * - `editClassList(text, change)`: rewrites a `className` string's content: replaces the unprefixed
 *   class of the edited utility group (`text-xl` → `text-3xl`; `md:text-xl` and `hover:bg-…` are left
 *   alone) or adds one, keeping every other class and the whitespace between them.
 * - `tailwindCompletions(query)`: known utilities, for the class chips' completion.
 * Pure and dependency-free: main writes the classes, the renderer offers them.
 */

/** The longest class the Design panel adds. */
export const TAILWIND_CLASS_MAX = 100;
/**
 * A class the Design panel may write into a `className` string: no quotes, braces, `&` (JSX decodes
 * entities), `<`, `>`, `$`, `\`, whitespace or `url(`.
 */
export function isTailwindClassToken(s: string): boolean {
  return s.length >= 1 && s.length <= TAILWIND_CLASS_MAX && /^[A-Za-z0-9_\-:/.%#[\]()!,@*+=~]+$/.test(s) && !/url\(/i.test(s);
}

// ------------------------------------------------------------------ colours

export const TAILWIND_SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
/** The default palette (tailwindcss 4.3 theme.css): per colour, its eleven shades as `L% C H` (OKLCH), 50 first. */
const PALETTE_OKLCH: Record<string, string> = {
  red: '97.1 0.013 17.38|93.6 0.032 17.717|88.5 0.062 18.334|80.8 0.114 19.571|70.4 0.191 22.216|63.7 0.237 25.331|57.7 0.245 27.325|50.5 0.213 27.518|44.4 0.177 26.899|39.6 0.141 25.723|25.8 0.092 26.042',
  orange: '98 0.016 73.684|95.4 0.038 75.164|90.1 0.076 70.697|83.7 0.128 66.29|75 0.183 55.934|70.5 0.213 47.604|64.6 0.222 41.116|55.3 0.195 38.402|47 0.157 37.304|40.8 0.123 38.172|26.6 0.079 36.259',
  amber: '98.7 0.022 95.277|96.2 0.059 95.617|92.4 0.12 95.746|87.9 0.169 91.605|82.8 0.189 84.429|76.9 0.188 70.08|66.6 0.179 58.318|55.5 0.163 48.998|47.3 0.137 46.201|41.4 0.112 45.904|27.9 0.077 45.635',
  yellow: '98.7 0.026 102.212|97.3 0.071 103.193|94.5 0.129 101.54|90.5 0.182 98.111|85.2 0.199 91.936|79.5 0.184 86.047|68.1 0.162 75.834|55.4 0.135 66.442|47.6 0.114 61.907|42.1 0.095 57.708|28.6 0.066 53.813',
  lime: '98.6 0.031 120.757|96.7 0.067 122.328|93.8 0.127 124.321|89.7 0.196 126.665|84.1 0.238 128.85|76.8 0.233 130.85|64.8 0.2 131.684|53.2 0.157 131.589|45.3 0.124 130.933|40.5 0.101 131.063|27.4 0.072 132.109',
  green: '98.2 0.018 155.826|96.2 0.044 156.743|92.5 0.084 155.995|87.1 0.15 154.449|79.2 0.209 151.711|72.3 0.219 149.579|62.7 0.194 149.214|52.7 0.154 150.069|44.8 0.119 151.328|39.3 0.095 152.535|26.6 0.065 152.934',
  emerald: '97.9 0.021 166.113|95 0.052 163.051|90.5 0.093 164.15|84.5 0.143 164.978|76.5 0.177 163.223|69.6 0.17 162.48|59.6 0.145 163.225|50.8 0.118 165.612|43.2 0.095 166.913|37.8 0.077 168.94|26.2 0.051 172.552',
  teal: '98.4 0.014 180.72|95.3 0.051 180.801|91 0.096 180.426|85.5 0.138 181.071|77.7 0.152 181.912|70.4 0.14 182.503|60 0.118 184.704|51.1 0.096 186.391|43.7 0.078 188.216|38.6 0.063 188.416|27.7 0.046 192.524',
  cyan: '98.4 0.019 200.873|95.6 0.045 203.388|91.7 0.08 205.041|86.5 0.127 207.078|78.9 0.154 211.53|71.5 0.143 215.221|60.9 0.126 221.723|52 0.105 223.128|45 0.085 224.283|39.8 0.07 227.392|30.2 0.056 229.695',
  sky: '97.7 0.013 236.62|95.1 0.026 236.824|90.1 0.058 230.902|82.8 0.111 230.318|74.6 0.16 232.661|68.5 0.169 237.323|58.8 0.158 241.966|50 0.134 242.749|44.3 0.11 240.79|39.1 0.09 240.876|29.3 0.066 243.157',
  blue: '97 0.014 254.604|93.2 0.032 255.585|88.2 0.059 254.128|80.9 0.105 251.813|70.7 0.165 254.624|62.3 0.214 259.815|54.6 0.245 262.881|48.8 0.243 264.376|42.4 0.199 265.638|37.9 0.146 265.522|28.2 0.091 267.935',
  indigo: '96.2 0.018 272.314|93 0.034 272.788|87 0.065 274.039|78.5 0.115 274.713|67.3 0.182 276.935|58.5 0.233 277.117|51.1 0.262 276.966|45.7 0.24 277.023|39.8 0.195 277.366|35.9 0.144 278.697|25.7 0.09 281.288',
  violet: '96.9 0.016 293.756|94.3 0.029 294.588|89.4 0.057 293.283|81.1 0.111 293.571|70.2 0.183 293.541|60.6 0.25 292.717|54.1 0.281 293.009|49.1 0.27 292.581|43.2 0.232 292.759|38 0.189 293.745|28.3 0.141 291.089',
  purple: '97.7 0.014 308.299|94.6 0.033 307.174|90.2 0.063 306.703|82.7 0.119 306.383|71.4 0.203 305.504|62.7 0.265 303.9|55.8 0.288 302.321|49.6 0.265 301.924|43.8 0.218 303.724|38.1 0.176 304.987|29.1 0.149 302.717',
  fuchsia: '97.7 0.017 320.058|95.2 0.037 318.852|90.3 0.076 319.62|83.3 0.145 321.434|74 0.238 322.16|66.7 0.295 322.15|59.1 0.293 322.896|51.8 0.253 323.949|45.2 0.211 324.591|40.1 0.17 325.612|29.3 0.136 325.661',
  pink: '97.1 0.014 343.198|94.8 0.028 342.258|89.9 0.061 343.231|82.3 0.12 346.018|71.8 0.202 349.761|65.6 0.241 354.308|59.2 0.249 0.584|52.5 0.223 3.958|45.9 0.187 3.815|40.8 0.153 2.432|28.4 0.109 3.907',
  rose: '96.9 0.015 12.422|94.1 0.03 12.58|89.2 0.058 10.001|81 0.117 11.638|71.2 0.194 13.428|64.5 0.246 16.439|58.6 0.253 17.585|51.4 0.222 16.935|45.5 0.188 13.697|41 0.159 10.272|27.1 0.105 12.094',
  slate: '98.4 0.003 247.858|96.8 0.007 247.896|92.9 0.013 255.508|86.9 0.022 252.894|70.4 0.04 256.788|55.4 0.046 257.417|44.6 0.043 257.281|37.2 0.044 257.287|27.9 0.041 260.031|20.8 0.042 265.755|12.9 0.042 264.695',
  gray: '98.5 0.002 247.839|96.7 0.003 264.542|92.8 0.006 264.531|87.2 0.01 258.338|70.7 0.022 261.325|55.1 0.027 264.364|44.6 0.03 256.802|37.3 0.034 259.733|27.8 0.033 256.848|21 0.034 264.665|13 0.028 261.692',
  zinc: '98.5 0 0|96.7 0.001 286.375|92 0.004 286.32|87.1 0.006 286.286|70.5 0.015 286.067|55.2 0.016 285.938|44.2 0.017 285.786|37 0.013 285.805|27.4 0.006 286.033|21 0.006 285.885|14.1 0.005 285.823',
  neutral: '98.5 0 0|97 0 0|92.2 0 0|87 0 0|70.8 0 0|55.6 0 0|43.9 0 0|37.1 0 0|26.9 0 0|20.5 0 0|14.5 0 0',
  stone: '98.5 0.001 106.423|97 0.001 106.424|92.3 0.003 48.717|86.9 0.005 56.366|70.9 0.01 56.259|55.3 0.013 58.071|44.4 0.011 73.639|37.4 0.01 67.558|26.8 0.007 34.298|21.6 0.006 56.043|14.7 0.004 49.25',
  mauve: '98.5 0 0|96 0.003 325.6|92.2 0.005 325.62|86.5 0.012 325.68|71.1 0.019 323.02|54.2 0.034 322.5|43.5 0.029 321.78|36.4 0.029 323.89|26.3 0.024 320.12|21.2 0.019 322.12|14.5 0.008 326',
  olive: '98.8 0.003 106.5|96.6 0.005 106.5|93 0.007 106.5|88 0.011 106.6|73.7 0.021 106.9|58 0.031 107.3|46.6 0.025 107.3|39.4 0.023 107.4|28.6 0.016 107.4|22.8 0.013 107.4|15.3 0.006 107.1',
  mist: '98.7 0.002 197.1|96.3 0.002 197.1|92.5 0.005 214.3|87.2 0.007 219.6|72.3 0.014 214.4|56 0.021 213.5|45 0.017 213.2|37.8 0.015 216|27.5 0.011 216.9|21.8 0.008 223.9|14.8 0.004 228.8',
  taupe: '98.6 0.002 67.8|96 0.002 17.2|92.2 0.005 34.3|86.8 0.007 39.5|71.4 0.014 41.2|54.7 0.021 43.1|43.8 0.017 39.3|36.7 0.016 35.7|26.8 0.011 36.5|21.4 0.009 43.1|14.7 0.004 49.3',
};
export const TAILWIND_COLOURS: readonly string[] = Object.keys(PALETTE_OKLCH);

const hex2 = (n: number) =>
  Math.round(Math.max(0, Math.min(255, n)))
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();

/** OKLCH (lightness 0–1, chroma, hue in degrees) as sRGB `#RRGGBB`, clipped to the sRGB gamut. */
export function oklchToHex(l: number, c: number, h: number): string {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l1 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m1 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s1 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1, -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1, -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1];
  const gamma = (x: number) => {
    const v = Math.max(0, Math.min(1, x));
    return v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
  };
  return `#${lin.map((x) => hex2(gamma(x) * 255)).join('')}`;
}

/**
 * A CSS colour as upper-case `#RRGGBB` (`#RRGGBBAA` when translucent): hex, `rgb()` / `rgba()`, or
 * `oklch()` as Tailwind writes it (`oklch(51.1% 0.262 276.966)`) and a browser computes it
 * (`oklch(0.511 0.262 276.966 / 0.5)`); else null.
 */
export function colourHex(value: string): string | null {
  const v = value.trim();
  const h = /^#([0-9a-f]{3,8})$/i.exec(v)?.[1];
  if (h && [3, 4, 6, 8].includes(h.length)) return `#${(h.length <= 4 ? [...h].map((c) => c + c).join('') : h).toUpperCase()}`;
  const alpha = (n: string | undefined, pct: string | undefined) => (n === undefined ? 1 : Math.max(0, Math.min(1, Number(n) / (pct ? 100 : 1))));
  const withAlpha = (hex: string, a: number) => (a < 1 ? `${hex}${hex2(a * 255)}` : hex);
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/i.exec(v);
  if (rgb) return withAlpha(`#${hex2(Number(rgb[1]))}${hex2(Number(rgb[2]))}${hex2(Number(rgb[3]))}`, alpha(rgb[4], rgb[5]));
  const ok = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+|none)(?:\s*\/\s*([\d.]+)(%?))?\s*\)$/i.exec(v);
  if (!ok) return null;
  const hex = oklchToHex(Number(ok[1]) / (ok[2] ? 100 : 1), Number(ok[3]), ok[4] === 'none' ? 0 : Number(ok[4]));
  return withAlpha(hex, alpha(ok[5], ok[6]));
}

let paletteHex: Map<string, string> | null = null;
/** `#RRGGBB` → `indigo-600` (and `black`, `white`); the first colour wins where two shades are equal. */
function palette(): Map<string, string> {
  if (paletteHex) return paletteHex;
  const out = new Map<string, string>([
    ['#000000', 'black'],
    ['#FFFFFF', 'white'],
  ]);
  for (const [name, shades] of Object.entries(PALETTE_OKLCH)) {
    shades.split('|').forEach((s, i) => {
      const [l, c, h] = s.split(' ').map(Number) as [number, number, number];
      const hex = oklchToHex(l / 100, c, h);
      if (!out.has(hex)) out.set(hex, `${name}-${TAILWIND_SHADES[i]}`);
    });
  }
  paletteHex = out;
  return out;
}

/** A palette colour's sRGB hex (`indigo-600` → `#4F39F6`), or null. */
export function tailwindColourHex(name: string): string | null {
  for (const [hex, n] of palette()) if (n === name) return hex;
  return null;
}

/** The palette name of an opaque `#RRGGBB` (one step per channel either way, for rounding), or null. */
function paletteName(hex6: string): string | null {
  const exact = palette().get(hex6);
  if (exact) return exact;
  const rgb = [1, 3, 5].map((i) => parseInt(hex6.slice(i, i + 2), 16));
  for (const [hex, name] of palette()) {
    if ([1, 3, 5].every((i, k) => Math.abs(parseInt(hex.slice(i, i + 2), 16) - rgb[k]!) <= 1)) return name;
  }
  return null;
}

/** `#4F39F6` → `indigo-600`, `#4F39F680` → `indigo-600/50`, `transparent`; else an arbitrary `[#123456]`. */
function colourValue(value: string): string | null {
  const v = value.trim().toLowerCase();
  if (v === 'transparent' || v === 'inherit') return v;
  if (v === 'currentcolor') return 'current';
  const hex = colourHex(value);
  if (!hex) return null;
  const name = paletteName(hex.slice(0, 7));
  if (name && hex.length === 7) return name;
  if (name) {
    const pct = (parseInt(hex.slice(7), 16) / 255) * 100;
    if (Math.abs(pct - Math.round(pct)) < 0.25) return `${name}/${Math.round(pct)}`;
  }
  return `[${hex}]`;
}

// ------------------------------------------------------------------ scales

const FONT_SIZES: Record<number, string> = { 12: 'xs', 14: 'sm', 16: 'base', 18: 'lg', 20: 'xl', 24: '2xl', 30: '3xl', 36: '4xl', 48: '5xl', 60: '6xl', 72: '7xl', 96: '8xl', 128: '9xl' };
const FONT_SIZE_NAMES = Object.values(FONT_SIZES);
const FONT_SIZE_CLASS = new RegExp(`^(?:${FONT_SIZE_NAMES.join('|')})(?:/.+)?$`);
const WEIGHTS: Record<string, string> = { 100: 'thin', 200: 'extralight', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
const LEADING: Record<string, string> = { 1: 'none', 1.25: 'tight', 1.375: 'snug', 1.5: 'normal', 1.625: 'relaxed', 2: 'loose' };
const TRACKING: Record<string, string> = { '-0.05': 'tighter', '-0.025': 'tight', 0: 'normal', 0.025: 'wide', 0.05: 'wider', 0.1: 'widest' };
const RADII: Record<number, string> = { 0: 'none', 2: 'xs', 4: 'sm', 6: 'md', 8: 'lg', 12: 'xl', 16: '2xl', 24: '3xl', 32: '4xl' };
const RADIUS_NAMES = ['none', 'xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', '4xl', 'full'];
const SHADOWS: Record<string, string> = {
  '2xs': '0 1px rgb(0 0 0 / 0.05)',
  xs: '0 1px 2px 0 rgb(0 0 0 / 0.05)',
  sm: '0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)',
  md: '0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)',
  lg: '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)',
  xl: '0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)',
  '2xl': '0 25px 50px -12px rgb(0 0 0 / 0.25)',
  inner: 'inset 0 2px 4px 0 rgb(0 0 0 / 0.05)',
};
/** Spacing steps offered for completion (any half step up to 96 is written as a class). */
const SPACING_STEPS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96];
const SPACING_MAX = 96;

const num = (n: number) => String(Math.round(n * 1000) / 1000);

/** A CSS value as an arbitrary Tailwind value (`[33px]`, spaces as `_`), or null when it cannot be one. */
function arbitrary(value: string): string | null {
  const v = `[${value.trim().replace(/\s+/g, '_')}]`;
  return isTailwindClassToken(`x-${v}`) ? v : null;
}

/** A length in px (`16px`, `1rem`, a bare number), or null. */
function px(value: string): number | null {
  const m = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? (m[2] === 'rem' ? n * 16 : n) : null;
}

/** A spacing-scale class: `p` + `16px` → `p-4`, `1px` → `p-px`, `-mt-2` for a negative length; else arbitrary. */
function spaceClass(prefix: string, value: string, words: Record<string, string> = {}): string | null {
  const v = value.trim();
  if (words[v]) return `${prefix}-${words[v]}`;
  const n = px(v);
  if (n !== null) {
    const a = Math.abs(n);
    const sign = n < 0 ? '-' : '';
    if (a === 1) return `${sign}${prefix}-px`;
    if (Number.isInteger((a / 4) * 2) && a / 4 <= SPACING_MAX) return `${sign}${prefix}-${num(a / 4)}`;
  }
  const arb = arbitrary(v);
  return arb ? `${prefix}-${arb}` : null;
}
const SIZE_WORDS: Record<string, string> = { '100%': 'full', auto: 'auto', 'fit-content': 'fit', 'max-content': 'max', 'min-content': 'min', '50%': '1/2', '25%': '1/4', '75%': '3/4' };

/** A box-shadow in a comparable form: per layer `inset`, four lengths in px and the colour as hex. */
function shadowKey(value: string): string {
  const layers: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of value) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      layers.push(cur);
      cur = '';
    } else cur += ch;
  }
  layers.push(cur);
  return layers
    .map((layer) => {
      let colour = '#000000';
      let inset = false;
      const lengths: string[] = [];
      for (const p of layer.trim().match(/[a-z]+\([^)]*\)|\S+/gi) ?? []) {
        const n = px(p);
        if (p === 'inset') inset = true;
        else if (n !== null) lengths.push(num(n));
        else colour = colourHex(p) ?? p;
      }
      while (lengths.length < 4) lengths.push('0');
      return `${inset ? 'inset ' : ''}${lengths.join(' ')} ${colour}`;
    })
    .join(',');
}
let shadowByKey: Map<string, string> | null = null;

// ------------------------------------------------------------------ utility groups

const COLOUR_WORD = new RegExp(`^(?:(?:${TAILWIND_COLOURS.join('|')})-(?:${TAILWIND_SHADES.join('|')})|black|white|transparent|current|inherit)(?:/[\\w.[\\]%]+)?$`);
/** The rest of a colour utility: a palette name, a keyword or an arbitrary colour. */
function isColour(rest: string): boolean {
  return COLOUR_WORD.test(rest) || /^\[(?:#|rgba?\(|hsla?\(|oklch\(|oklab\(|color:|var\(|color-mix\()/i.test(rest) || /^\((?:color:)?--[\w-]+\)$/.test(rest);
}
const LENGTH_ARB = /^\[(?:length:)?-?(?:\d*\.?\d+(?:px|rem|em|%|vw|vh|ch|ex|lh|svh|dvh)?|calc\(.*\)|clamp\(.*\)|min\(.*\)|max\(.*\))\]$/;
const SPACE_REST = /^(?:px|\d*\.?\d+|\[[^\]]+\]|\(--[\w-]+\)|auto|full|screen|fit|min|max|svh|dvh|lvh|svw|dvw|lvw|\d+\/\d+|[2-7]?xs|sm|md|lg|xl|[2-7]xl|prose|none)$/;

/** A class's variants (`md:`, `hover:`), its important mark (`!` before or after) and negative sign, apart from the utility. */
export function splitTailwindClass(cls: string): { variants: string; important: '' | 'before' | 'after'; negative: boolean; utility: string } {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < cls.length; i++) {
    const ch = cls[i];
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ':' && depth === 0) cut = i + 1;
  }
  let utility = cls.slice(cut);
  let important: '' | 'before' | 'after' = '';
  if (utility.startsWith('!')) {
    important = 'before';
    utility = utility.slice(1);
  } else if (utility.endsWith('!')) {
    important = 'after';
    utility = utility.slice(0, -1);
  }
  const negative = utility.startsWith('-');
  return { variants: cls.slice(0, cut), important, negative, utility: negative ? utility.slice(1) : utility };
}

const SIDE_NAME: Record<string, string> = { '': '', x: '-x', y: '-y', t: '-top', r: '-right', b: '-bottom', l: '-left', s: '-start', e: '-end' };
const CORNERS: Record<string, string> = { tl: 'top-left', tr: 'top-right', br: 'bottom-right', bl: 'bottom-left' };

/**
 * What a class sets, by the CSS property a Design panel edit names (its variants ignored):
 * `text-xl` → `font-size`, `p-4` → `padding`, `pt-8` → `padding-top`, `px-4` → `padding-x`,
 * `bg-slate-800` → `background-color`. Undefined for classes no edit touches (`grid-cols-3`,
 * `transition`, `font-sans`, `bg-gradient-to-r`).
 */
export function tailwindGroupOf(cls: string): string | undefined {
  const { utility: u } = splitTailwindClass(cls);
  let m: RegExpExecArray | null;
  if ((m = /^([pm])([xytrblse]?)-(.+)$/.exec(u)) && SPACE_REST.test(m[3]!)) return `${m[1] === 'p' ? 'padding' : 'margin'}${SIDE_NAME[m[2]!]}`;
  if ((m = /^gap(?:-([xy]))?-(.+)$/.exec(u)) && SPACE_REST.test(m[2]!)) return m[1] === 'x' ? 'column-gap' : m[1] === 'y' ? 'row-gap' : 'gap';
  if ((m = /^(min-|max-)?([wh])-(.+)$/.exec(u)) && SPACE_REST.test(m[3]!)) return `${m[1] ?? ''}${m[2] === 'w' ? 'width' : 'height'}`;
  if ((m = /^size-(.+)$/.exec(u)) && SPACE_REST.test(m[1]!)) return 'size';
  if ((m = /^text-(.+)$/.exec(u))) {
    const rest = m[1]!;
    if (/^(left|center|right|justify|start|end)$/.test(rest)) return 'text-align';
    if (FONT_SIZE_CLASS.test(rest) || LENGTH_ARB.test(rest.replace(/\/[^\]]+$/, ''))) return 'font-size';
    return isColour(rest) ? 'color' : undefined;
  }
  if ((m = /^bg-(.+)$/.exec(u))) return isColour(m[1]!) ? 'background-color' : undefined;
  if ((m = /^font-(.+)$/.exec(u))) return Object.values(WEIGHTS).includes(m[1]!) || /^\[\d+\]$/.test(m[1]!) ? 'font-weight' : undefined;
  if (/^(italic|not-italic)$/.test(u)) return 'font-style';
  if (/^(uppercase|lowercase|capitalize|normal-case)$/.test(u)) return 'text-transform';
  if (/^(underline|overline|line-through|no-underline)$/.test(u)) return 'text-decoration';
  if (/^leading-/.test(u)) return 'line-height';
  if (/^tracking-/.test(u)) return 'letter-spacing';
  if ((m = /^rounded(?:-(tl|tr|br|bl|ss|se|es|ee|t|r|b|l|s|e))?(?:-(.+))?$/.exec(u))) {
    if (m[2] !== undefined && !RADIUS_NAMES.includes(m[2]) && !/^\[.+\]$/.test(m[2])) return undefined;
    if (m[1] === undefined) return 'border-radius';
    return CORNERS[m[1]] ? `border-${CORNERS[m[1]]}-radius` : `border-radius-${m[1]}`;
  }
  if ((m = /^border(?:-(.+))?$/.exec(u))) {
    const rest = m[1];
    if (rest === undefined || /^\d+$/.test(rest) || LENGTH_ARB.test(rest)) return 'border-width';
    if (/^(solid|dashed|dotted|double|hidden|none)$/.test(rest)) return 'border-style';
    return isColour(rest) ? 'border-color' : undefined;
  }
  if ((m = /^shadow(?:-(.+))?$/.exec(u))) {
    const rest = m[1];
    return rest === undefined || rest === 'none' || SHADOWS[rest] !== undefined || (/^\[.+\]$/.test(rest) && !isColour(rest)) ? 'box-shadow' : undefined;
  }
  if (/^opacity-/.test(u)) return 'opacity';
  if (/^(block|inline-block|inline|flex|inline-flex|grid|inline-grid|hidden|contents|table|flow-root|list-item)$/.test(u)) return 'display';
  if (/^flex-(row|col|row-reverse|col-reverse)$/.test(u)) return 'flex-direction';
  if (/^flex-(wrap|nowrap|wrap-reverse)$/.test(u)) return 'flex-wrap';
  if (/^flex-(1|auto|initial|none|\d+|\[.+\])$/.test(u)) return 'flex';
  if (/^grow(-.+)?$/.test(u)) return 'flex-grow';
  if (/^shrink(-.+)?$/.test(u)) return 'flex-shrink';
  if (/^basis-/.test(u)) return 'flex-basis';
  if (/^items-(start|end|center|baseline|stretch)$/.test(u)) return 'align-items';
  if (/^justify-(start|end|center|between|around|evenly|stretch|normal)$/.test(u)) return 'justify-content';
  if (/^self-(auto|start|end|center|stretch|baseline)$/.test(u)) return 'align-self';
  return undefined;
}

/** The groups an edit of a CSS property replaces: `padding` every padding class, `padding-top` only `pt-*`. */
function replacedGroups(prop: string): string[] {
  const box = /^(padding|margin)$/.exec(prop);
  if (box) return Object.values(SIDE_NAME).map((s) => `${box[1]}${s}`);
  if (prop === 'gap') return ['gap', 'row-gap', 'column-gap'];
  if (prop === 'border-radius') return ['border-radius', ...Object.values(CORNERS).map((c) => `border-${c}-radius`), ...['ss', 'se', 'es', 'ee', 't', 'r', 'b', 'l', 's', 'e'].map((s) => `border-radius-${s}`)];
  return [prop];
}

// ------------------------------------------------------------------ CSS → class

const DISPLAY: Record<string, string> = { block: 'block', 'inline-block': 'inline-block', inline: 'inline', flex: 'flex', 'inline-flex': 'inline-flex', grid: 'grid', 'inline-grid': 'inline-grid', none: 'hidden', contents: 'contents' };
const DIRECTION: Record<string, string> = { row: 'flex-row', column: 'flex-col', 'row-reverse': 'flex-row-reverse', 'column-reverse': 'flex-col-reverse' };
const WRAP: Record<string, string> = { wrap: 'flex-wrap', nowrap: 'flex-nowrap', 'wrap-reverse': 'flex-wrap-reverse' };
const ALIGN: Record<string, string> = { 'flex-start': 'start', start: 'start', center: 'center', 'flex-end': 'end', end: 'end', baseline: 'baseline', stretch: 'stretch' };
const JUSTIFY: Record<string, string> = { 'flex-start': 'start', start: 'start', center: 'center', 'flex-end': 'end', end: 'end', 'space-between': 'between', 'space-around': 'around', 'space-evenly': 'evenly', stretch: 'stretch', normal: 'normal' };
const TRANSFORM: Record<string, string> = { uppercase: 'uppercase', lowercase: 'lowercase', capitalize: 'capitalize', none: 'normal-case' };
const DECORATION: Record<string, string> = { underline: 'underline', overline: 'overline', 'line-through': 'line-through', none: 'no-underline' };
const FLEX: Record<string, string> = { '1': 'flex-1', '1 1 0%': 'flex-1', auto: 'flex-auto', '1 1 auto': 'flex-auto', none: 'flex-none', '0 0 auto': 'flex-none', initial: 'flex-initial', '0 1 auto': 'flex-initial' };
const CORNER_PREFIX: Record<string, string> = { 'border-top-left-radius': 'rounded-tl', 'border-top-right-radius': 'rounded-tr', 'border-bottom-right-radius': 'rounded-br', 'border-bottom-left-radius': 'rounded-bl' };
const COLOUR_PREFIX: Record<string, string> = { color: 'text', 'background-color': 'bg', 'border-color': 'border' };

/** The class for a declaration, or null (the property or value has no utility: it stays a style). */
function classFor(prop: string, v: string): string | null {
  const low = v.toLowerCase();
  const word = (table: Record<string, string>, prefix = '') => (table[low] ? `${prefix}${table[low]}` : null);
  const orArbitrary = (prefix: string) => {
    const a = arbitrary(v);
    return a ? `${prefix}-${a}` : null;
  };
  let m: RegExpExecArray | null;
  switch (prop) {
    case 'font-size': {
      const n = px(v);
      return n !== null && FONT_SIZES[n] ? `text-${FONT_SIZES[n]}` : orArbitrary('text');
    }
    case 'font-weight':
      return WEIGHTS[v] ? `font-${WEIGHTS[v]}` : /^\d{1,3}$/.test(v) ? `font-[${v}]` : null;
    case 'font-style':
      return low === 'italic' ? 'italic' : low === 'normal' ? 'not-italic' : null;
    case 'line-height': {
      if (low === 'normal') return null;
      if (/^\d*\.?\d+$/.test(v) && LEADING[num(Number(v))]) return `leading-${LEADING[num(Number(v))]}`;
      const n = /(px|rem)$/.test(v) ? px(v) : null;
      if (n !== null && Number.isInteger((n / 4) * 2)) return `leading-${num(n / 4)}`;
      return orArbitrary('leading');
    }
    case 'letter-spacing': {
      if (low === 'normal' || v === '0' || v === '0px' || v === '0em') return 'tracking-normal';
      if ((m = /^(-?\d*\.?\d+)em$/.exec(v)) && TRACKING[num(Number(m[1]))]) return `tracking-${TRACKING[num(Number(m[1]))]}`;
      return orArbitrary('tracking');
    }
    case 'text-align':
      return /^(left|center|right|justify|start|end)$/.test(low) ? `text-${low}` : null;
    case 'text-transform':
      return word(TRANSFORM);
    case 'text-decoration':
      return word(DECORATION);
    case 'color':
    case 'background-color':
    case 'border-color': {
      const c = colourValue(v);
      return c ? `${COLOUR_PREFIX[prop]}-${c}` : null;
    }
    case 'opacity': {
      const n = low.endsWith('%') ? Number(low.slice(0, -1)) / 100 : Number(low);
      if (!Number.isFinite(n) || n < 0 || n > 1) return null;
      const pct = Math.round(n * 10000) / 100;
      return Number.isInteger(pct) ? `opacity-${pct}` : `opacity-[${num(n)}]`;
    }
    case 'box-shadow': {
      if (low === 'none') return 'shadow-none';
      shadowByKey ??= new Map(Object.entries(SHADOWS).map(([name, css]) => [shadowKey(css), name]));
      const named = shadowByKey.get(shadowKey(v));
      return named ? `shadow-${named}` : orArbitrary('shadow');
    }
    case 'border-radius':
    case 'border-top-left-radius':
    case 'border-top-right-radius':
    case 'border-bottom-right-radius':
    case 'border-bottom-left-radius': {
      const prefix = CORNER_PREFIX[prop] ?? 'rounded';
      const n = px(v);
      if (v === '50%' || (n !== null && n >= 9999)) return `${prefix}-full`;
      return n !== null && RADII[n] !== undefined ? `${prefix}-${RADII[n]}` : orArbitrary(prefix);
    }
    case 'border-width': {
      const n = px(v);
      if (n !== null && Number.isInteger(n) && n >= 0) return n === 1 ? 'border' : `border-${n}`;
      return orArbitrary('border');
    }
    case 'border-style':
      return /^(solid|dashed|dotted|double|hidden|none)$/.test(low) ? `border-${low}` : null;
    case 'display':
      return word(DISPLAY);
    case 'flex-direction':
      return word(DIRECTION);
    case 'flex-wrap':
      return word(WRAP);
    case 'align-items':
      return word(ALIGN, 'items-');
    case 'justify-content':
      return word(JUSTIFY, 'justify-');
    case 'align-self':
      return low === 'auto' ? 'self-auto' : word(ALIGN, 'self-');
    case 'flex':
      return word(FLEX) ?? orArbitrary('flex');
    case 'flex-grow':
      return /^\d+$/.test(v) ? (v === '1' ? 'grow' : `grow-${v}`) : null;
    case 'flex-shrink':
      return /^\d+$/.test(v) ? (v === '1' ? 'shrink' : `shrink-${v}`) : null;
    case 'flex-basis':
      return spaceClass('basis', v, SIZE_WORDS);
    case 'gap':
    case 'row-gap':
    case 'column-gap': {
      const c = spaceClass(prop === 'gap' ? 'gap' : prop === 'row-gap' ? 'gap-y' : 'gap-x', v);
      return c && !c.startsWith('-') ? c : null;
    }
    case 'width':
    case 'height':
    case 'min-width':
    case 'max-width':
    case 'min-height':
    case 'max-height': {
      const wide = prop.endsWith('width');
      const prefix = `${prop.startsWith('min') ? 'min-' : prop.startsWith('max') ? 'max-' : ''}${wide ? 'w' : 'h'}`;
      const words = { ...SIZE_WORDS, [wide ? '100vw' : '100vh']: 'screen', ...(prop.startsWith('max') ? { none: 'none' } : {}) };
      const c = spaceClass(prefix, v, words);
      return c && !c.startsWith('-') ? c : null;
    }
  }
  if ((m = /^(padding|margin)(?:-(top|right|bottom|left))?$/.exec(prop))) {
    const side = { top: 't', right: 'r', bottom: 'b', left: 'l' }[m[2] ?? ''] ?? '';
    const pad = m[1] === 'padding';
    const c = spaceClass(`${pad ? 'p' : 'm'}${side}`, v, pad ? {} : { auto: 'auto' });
    return c && !(pad && c.startsWith('-')) ? c : null;
  }
  return null;
}

/** The properties `tailwindFor` writes as classes. */
const CLASS_PROPS = new Set([
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'text-decoration',
  'color',
  'background-color',
  'border-color',
  'opacity',
  'box-shadow',
  'border-radius',
  ...Object.keys(CORNER_PREFIX),
  'border-width',
  'border-style',
  'display',
  'flex-direction',
  'flex-wrap',
  'align-items',
  'justify-content',
  'align-self',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'gap',
  'row-gap',
  'column-gap',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
]);

/** What `editClassList` does for one declaration. */
export interface TailwindChange {
  /** The utility groups whose unprefixed classes the new class replaces. */
  replaces: string[];
  /** The new class; null removes the groups' classes (the declaration's empty value). */
  cls: string | null;
}

/**
 * The Tailwind change for a Design panel declaration, or null when it is not written as a class
 * (`font-family`, a value with no utility such as `line-height: normal`): it stays an inline style.
 */
export function tailwindFor(prop: string, value: string): TailwindChange | null {
  if (!CLASS_PROPS.has(prop)) return null;
  const v = value.trim();
  if (v === '') return { replaces: replacedGroups(prop), cls: null };
  const cls = classFor(prop, v);
  return cls && isTailwindClassToken(cls) ? { replaces: replacedGroups(prop), cls } : null;
}

// ------------------------------------------------------------------ editing a class list

type ClassToken = { ws: string; cls: string };
/** A class list's text as classes with the whitespace before each, and the whitespace after the last. */
function tokens(text: string): { classes: ClassToken[]; tail: string } {
  const classes: ClassToken[] = [];
  const re = /(\s*)(\S+)/g;
  let m: RegExpExecArray | null;
  let end = 0;
  while ((m = re.exec(text))) {
    classes.push({ ws: m[1]!, cls: m[2]! });
    end = re.lastIndex;
  }
  return { classes, tail: text.slice(end) };
}
/** The text again: the first class keeps the list's leading whitespace, later ones theirs (or one space). */
function join(classes: readonly ClassToken[], lead: string, tail: string): string {
  return classes.map((c, i) => (i === 0 ? lead : c.ws || ' ') + c.cls).join('') + tail;
}
const important = (was: string, cls: string) => {
  const mark = splitTailwindClass(was).important;
  return mark === 'before' ? `!${cls}` : mark === 'after' ? `${cls}!` : cls;
};

/**
 * A class list with one declaration written as Tailwind: the first unprefixed class of the groups
 * the change replaces takes the new class (keeping its `!`), the others of those groups go; with
 * none, the new class goes last. `width` / `height` over a `size-*` class split it (`size-10` →
 * `h-10` beside the new `w-*`). Classes with a variant (`md:text-xl`, `hover:bg-…`) are never touched.
 */
export function editClassList(text: string, change: TailwindChange): string {
  const t = tokens(text);
  const replaces = new Set(change.replaces);
  const out: ClassToken[] = [];
  let placed = change.cls === null;
  for (const c of t.classes) {
    const group = splitTailwindClass(c.cls).variants === '' ? tailwindGroupOf(c.cls) : undefined;
    if (group === 'size' && (replaces.has('width') || replaces.has('height'))) {
      const rest = splitTailwindClass(c.cls).utility.slice('size-'.length);
      out.push({ ws: c.ws, cls: important(c.cls, `${replaces.has('width') ? 'h' : 'w'}-${rest}`) });
    } else if (!group || !replaces.has(group)) out.push(c);
    else if (!placed) {
      out.push({ ws: c.ws, cls: important(c.cls, change.cls!) });
      placed = true;
    }
  }
  if (!placed) out.push({ ws: ' ', cls: change.cls! });
  return join(out, t.classes[0]?.ws ?? '', t.classes.length ? t.tail : '');
}

/** Add a class (when it is not there yet) or remove every copy of it. */
export function toggleClass(text: string, cls: string, on: boolean): string {
  const t = tokens(text);
  const lead = t.classes[0]?.ws ?? '';
  const tail = t.classes.length ? t.tail : '';
  if (on) return t.classes.some((c) => c.cls === cls) ? text : join([...t.classes, { ws: ' ', cls }], lead, tail);
  const kept = t.classes.filter((c) => c.cls !== cls);
  return kept.length === t.classes.length ? text : join(kept, lead, tail);
}

/**
 * The classes a new one takes the place of: those of its utility group with the same variants
 * (adding `rounded-full` replaces `rounded-lg`, `md:text-xl` replaces `md:text-lg`; `pt-8` keeps `p-4`).
 * Two classes of a group both kept would leave the winner to Tailwind's CSS order, not the user.
 */
export function classesReplacedBy(classes: readonly string[], cls: string): string[] {
  const group = tailwindGroupOf(cls);
  if (!group) return [];
  const variants = splitTailwindClass(cls).variants;
  return classes.filter((c) => c !== cls && splitTailwindClass(c).variants === variants && tailwindGroupOf(c) === group);
}

/** The classes of a class list, in order. */
export function classesOf(text: string): string[] {
  return tokens(text).classes.map((c) => c.cls);
}

// ------------------------------------------------------------------ completion

let known: string[] | null = null;
/** Known utilities of the default theme, for the class chips' completion. */
export function tailwindUtilities(): readonly string[] {
  if (known) return known;
  const spaces = ['px', ...SPACING_STEPS.map(num)];
  const k: string[] = [
    ...Object.values(DISPLAY),
    ...Object.values(DIRECTION),
    ...Object.values(WRAP),
    ...new Set(Object.values(FLEX)),
    'grow',
    'grow-0',
    'shrink',
    'shrink-0',
    ...new Set(Object.values(ALIGN).map((a) => `items-${a}`)),
    ...new Set(Object.values(JUSTIFY).map((a) => `justify-${a}`)),
    ...['auto', 'start', 'center', 'end', 'stretch', 'baseline'].map((a) => `self-${a}`),
    ...FONT_SIZE_NAMES.map((s) => `text-${s}`),
    ...Object.values(WEIGHTS).map((w) => `font-${w}`),
    'font-sans',
    'font-serif',
    'font-mono',
    'italic',
    'not-italic',
    ...['left', 'center', 'right', 'justify'].map((a) => `text-${a}`),
    ...Object.values(TRANSFORM),
    ...Object.values(DECORATION),
    ...Object.values(LEADING).map((l) => `leading-${l}`),
    ...Object.values(TRACKING).map((l) => `tracking-${l}`),
    'rounded',
    ...RADIUS_NAMES.map((r) => `rounded-${r}`),
    'shadow',
    ...Object.keys(SHADOWS).map((s) => `shadow-${s}`),
    'shadow-none',
    'border',
    ...[0, 2, 4, 8].map((n) => `border-${n}`),
    ...['solid', 'dashed', 'dotted', 'double', 'none'].map((s) => `border-${s}`),
    ...Array.from({ length: 21 }, (_, i) => `opacity-${i * 5}`),
    ...['full', 'auto', 'fit', 'screen', '1/2', '1/3', '2/3', '1/4', '3/4'].flatMap((w) => [`w-${w}`, `h-${w}`]),
    'mx-auto',
    ...['p', 'px', 'py', 'pt', 'pr', 'pb', 'pl', 'm', 'mx', 'my', 'mt', 'mr', 'mb', 'ml', 'gap', 'gap-x', 'gap-y', 'w', 'h', 'size', 'space-x', 'space-y'].flatMap((p) => spaces.map((s) => `${p}-${s}`)),
  ];
  for (const prefix of ['bg', 'text', 'border']) {
    k.push(`${prefix}-black`, `${prefix}-white`, `${prefix}-transparent`);
    for (const c of TAILWIND_COLOURS) for (const s of TAILWIND_SHADES) k.push(`${prefix}-${c}-${s}`);
  }
  known = [...new Set(k)];
  return known;
}

/** Up to `limit` known utilities starting with what is typed, its variants kept (`md:bg-ind` → `md:bg-indigo-50`, …). */
export function tailwindCompletions(query: string, limit = 40): string[] {
  const q = query.trim();
  if (!q) return [];
  const { variants, important: mark, negative, utility } = splitTailwindClass(q);
  const lead = `${variants}${mark === 'before' ? '!' : ''}${negative ? '-' : ''}`;
  const out: string[] = [];
  for (const u of tailwindUtilities()) {
    if (!u.startsWith(utility)) continue;
    out.push(`${lead}${u}`);
    if (out.length >= limit) break;
  }
  return out;
}
