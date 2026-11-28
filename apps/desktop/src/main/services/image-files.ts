/**
 * Image files of the Files viewer and its tools (files.readImage / files.writeImage): which
 * extensions are read as images, which can be written, and a magic-byte check so the tools can
 * only write real image bytes under an image name (never, say, a script under `x.png`).
 */
import { extname } from 'node:path';

/** Read as images by the viewer (SVG is text: it goes through files.read). */
export const READABLE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico']);

/** What the image tools encode (canvas PNG/JPEG/WebP, and ICO wrapping a PNG). */
export const WRITABLE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'ico']);

/** Lower-case extension without the dot (`''` when there is none). */
export const imageExt = (path: string): string => extname(path).slice(1).toLowerCase();

const startsWith = (buf: Uint8Array, bytes: readonly number[], at = 0) =>
  buf.length >= at + bytes.length && bytes.every((b, i) => buf[at + i] === b);

/** True when `buf` holds an image of the kind its extension `ext` names. */
export function matchesImageExt(ext: string, buf: Uint8Array): boolean {
  switch (ext) {
    case 'png':
      return startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpg':
    case 'jpeg':
      return startsWith(buf, [0xff, 0xd8, 0xff]);
    case 'webp':
      return startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && startsWith(buf, [0x57, 0x45, 0x42, 0x50], 8);
    case 'ico':
      // ICONDIR: reserved 0, type 1 (icon), at least one image.
      return startsWith(buf, [0, 0, 1, 0]) && buf.length >= 6 && (buf[4]! | (buf[5]! << 8)) > 0;
    default:
      return false;
  }
}

/** Strict base64 (what canvas encoders and FileReader produce), so a bad payload fails loudly. */
export function decodeBase64(data: string): Buffer | undefined {
  if (!data || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
  return Buffer.from(data, 'base64');
}
