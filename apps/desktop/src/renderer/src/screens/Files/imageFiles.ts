/**
 * Pure helpers for the Files image viewer and its tools: which files open as images, their MIME
 * types, crop and resize maths, output names, and an ICO container around a PNG. Paths are
 * checkout-relative with `/` separators.
 */

/** Raster images the viewer shows (read with files.readImage). Keep in step with main's list. */
const RASTER_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const SVG_EXT = /\.svg$/i;

export const isRasterImagePath = (path: string): boolean => RASTER_EXT.test(path);
/** SVG is text: it opens on its rendered image, with Edit showing the source beside it (like Markdown). */
export const isSvgPath = (path: string): boolean => SVG_EXT.test(path);

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
};

export const extOf = (path: string): string => /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? '';

/** A data: URL for base64 image bytes (the renderer CSP allows data: images). */
export const imageDataUrl = (path: string, base64: string): string =>
  `data:${MIME[extOf(path)] ?? 'application/octet-stream'};base64,${base64}`;

/**
 * A data: URL for SVG source. Shown through `<img>`, so its scripts never run and it loads nothing
 * from the network: an image document is sandboxed by the browser.
 */
export const svgDataUrl = (source: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;

/** What the image tools write. */
export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'ico';
export const IMAGE_FORMATS: ReadonlyArray<{ format: ImageFormat; label: string; lossy: boolean }> = [
  { format: 'png', label: 'PNG', lossy: false },
  { format: 'jpeg', label: 'JPEG', lossy: true },
  { format: 'webp', label: 'WebP', lossy: true },
  { format: 'ico', label: 'ICO', lossy: false },
];
export const FORMAT_EXT: Record<ImageFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp', ico: 'ico' };
export const FORMAT_MIME: Record<ImageFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  ico: 'image/png' /* wrapped */,
};

/** The format of a file the tools can write back to, or undefined (gif, avif, bmp, svg...). */
export function formatOfPath(path: string): ImageFormat | undefined {
  const ext = extOf(path);
  if (ext === 'jpg' || ext === 'jpeg') return 'jpeg';
  return ext === 'png' || ext === 'webp' || ext === 'ico' ? ext : undefined;
}

/** Largest side of an ICO image (the format stores 1-256). */
export const ICO_MAX = 256;
/** "Optimize for web": the longest side is brought down to this, WebP at WEB_QUALITY. */
export const WEB_MAX = 1920;
export const WEB_QUALITY = 80;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A crop rectangle in whole pixels, inside a `width` × `height` image and at least 1 × 1. */
export function clampRect(r: Rect, width: number, height: number): Rect {
  const x = Math.min(Math.max(0, Math.round(r.x)), Math.max(0, width - 1));
  const y = Math.min(Math.max(0, Math.round(r.y)), Math.max(0, height - 1));
  const w = Math.min(Math.max(1, Math.round(r.w)), width - x);
  const h = Math.min(Math.max(1, Math.round(r.h)), height - y);
  return { x, y, w, h };
}

/** The largest rectangle of `aspect` (w / h) centred in `r` (the crop presets: 1:1, 16:9...). */
export function fitAspect(r: Rect, aspect: number): Rect {
  let w = r.w;
  let h = Math.round(w / aspect);
  if (h > r.h) {
    h = r.h;
    w = Math.round(h * aspect);
  }
  return {
    x: Math.round(r.x + (r.w - w) / 2),
    y: Math.round(r.y + (r.h - h) / 2),
    w: Math.max(1, w),
    h: Math.max(1, h),
  };
}

/** `w` × `h` scaled down (never up) so its longest side is at most `max`. */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number } {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/** The other side of a resize that keeps the aspect ratio `w0` : `h0`. */
export const keepAspect = (value: number, from: number, to: number): number =>
  Math.max(1, Math.round((value * to) / from));

/**
 * The default name for an edited copy: `logo.png` → `logo-edited.png`, or `logo.webp` when only the
 * format changes. `taken` names are skipped (`logo-edited-2.png`...).
 */
export function outputName(
  path: string,
  format: ImageFormat,
  taken: (path: string) => boolean = () => false,
): string {
  const slash = path.lastIndexOf('/');
  const dir = slash >= 0 ? path.slice(0, slash + 1) : '';
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = FORMAT_EXT[format];
  const sameExt = formatOfPath(path) === format;
  const first = sameExt ? `${dir}${stem}-edited.${ext}` : `${dir}${stem}.${ext}`;
  if (!taken(first)) return first;
  for (let i = 2; i < 1000; i++) {
    const c = `${dir}${stem}-edited-${i}.${ext}`;
    if (!taken(c)) return c;
  }
  return first;
}

/** Bytes as "512 B", "84.2 KB", "3.1 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** An ICO file holding one PNG image of `width` × `height` (each 1-256). */
export function encodeIco(png: Uint8Array, width: number, height: number): Uint8Array {
  if (width < 1 || height < 1 || width > ICO_MAX || height > ICO_MAX)
    throw new Error(`An icon is at most ${ICO_MAX} × ${ICO_MAX} pixels`);
  const out = new Uint8Array(6 + 16 + png.length);
  const v = new DataView(out.buffer);
  v.setUint16(0, 0, true); // reserved
  v.setUint16(2, 1, true); // type: icon
  v.setUint16(4, 1, true); // one image
  out[6] = width === 256 ? 0 : width;
  out[7] = height === 256 ? 0 : height;
  out[8] = 0; // no palette
  out[9] = 0; // reserved
  v.setUint16(10, 1, true); // colour planes
  v.setUint16(12, 32, true); // bits per pixel
  v.setUint32(14, png.length, true);
  v.setUint32(18, 22, true); // offset of the image data
  out.set(png, 22);
  return out;
}

/** Bytes → base64 (chunked: spreading a large array into fromCharCode overflows the stack). */
export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
