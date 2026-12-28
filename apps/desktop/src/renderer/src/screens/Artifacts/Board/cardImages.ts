/**
 * Images in a card's description (kanban-boards.md › Images): a pasted or dropped screenshot becomes
 * `images/<sha256>.<ext>`, kept in memory until the description is saved (it goes to main with that
 * batch), and the board's saved images are read with `artifacts.readFile` and shown as data: URLs
 * (the CSP allows no other image source the renderer could point at a file).
 */
import { useEffect, useMemo, useState } from 'react';
import { CARD_IMAGE_LIMITS, CARD_IMAGE_TYPES, cardImageMime, cardImagePath, cardImageRefs } from '@oide/protocol';
import { oide } from '../../../lib/bridge';

/** A pasted image not saved yet: its path, its base64 and a data: URL to show it. */
export interface PendingCardImage {
  path: string;
  data: string;
  url: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const MB = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** The image files a paste or drop carries (none: a plain text paste goes on as usual). */
export function imageFiles(list: FileList | null | undefined): File[] {
  return list ? [...list].filter((f) => /^image\//i.test(f.type) || /\.(png|jpe?g|gif|webp)$/i.test(f.name)) : [];
}

/** The most pixels an iPhone draws on a canvas: a photo of 48 megapixels is made smaller. */
const CANVAS_PIXELS = 16_000_000;

/**
 * A big screenshot or a phone's photo re-encoded as WebP (smaller, still sharp), or undefined when the browser cannot.
 * Safari writes no WebP (it answers with a PNG): JPEG there.
 */
async function shrink(file: Blob): Promise<Uint8Array | undefined> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return undefined;
  try {
    const bmp = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, Math.sqrt(CANVAS_PIXELS / (bmp.width * bmp.height)));
    canvas.width = Math.floor(bmp.width * scale);
    canvas.height = Math.floor(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const encode = (type: string, q: number) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, q));
    let type = 'image/webp';
    for (const q of [0.9, 0.75, 0.6]) {
      let blob = await encode(type, q);
      if (blob && blob.type !== type && ctx) {
        type = 'image/jpeg';
        // JPEG has no transparency: white behind it, not black.
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        blob = await encode(type, q);
      }
      if (!blob) return undefined;
      if (blob.size <= CARD_IMAGE_LIMITS.bytes) return new Uint8Array(await blob.arrayBuffer());
    }
  } catch {
    // Not decodable here: the caller says the image is too large.
  }
  return undefined;
}

/**
 * Read a pasted or dropped file as a card image: PNG, JPEG, GIF or WebP up to the size limit (a larger
 * one is re-encoded as WebP first). Returns the image, or a sentence saying why it cannot be one.
 */
export async function readCardImage(file: Blob): Promise<PendingCardImage | string> {
  let bytes: Uint8Array | undefined = new Uint8Array(await file.arrayBuffer());
  if (!cardImagePath(bytes)) return `Only ${Object.keys(CARD_IMAGE_TYPES).map((x) => x.toUpperCase()).join(', ')} images can go in a card.`;
  if (bytes.length > CARD_IMAGE_LIMITS.bytes) {
    bytes = await shrink(file);
    if (!bytes) return `The image is larger than ${MB(CARD_IMAGE_LIMITS.bytes)}.`;
  }
  const path = cardImagePath(bytes)!;
  const data = bytesToBase64(bytes);
  return { path, data, url: `data:${cardImageMime(path)};base64,${data}` };
}

/** Where to put an image's Markdown in `text` at `at`: on a line of its own. */
export function insertImageMarkdown(text: string, at: number, markdown: string): { text: string; cursor: number } {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === '' || before.endsWith('\n') ? '' : '\n';
  const tail = after.startsWith('\n') ? '' : '\n';
  const inserted = `${lead}${markdown}${tail}`;
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}

/**
 * Saved images, by board and path. The name is the content's hash, so an entry never goes stale; the
 * newest 60 are kept. Pasted images go in when they are saved, so the card shows them at once.
 */
const cache = new Map<string, string>();
const CACHE_MAX = 60;
const key = (boardId: string, path: string) => `${boardId}\n${path}`;

export function rememberCardImage(boardId: string, path: string, url: string): void {
  const k = key(boardId, path);
  cache.delete(k);
  cache.set(k, url);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
}

/** The data: URLs of the card images `markdown` shows, as they load (a missing file stays out). */
export function useCardImages(boardId: string, markdown: string, version?: number): Record<string, string> {
  const paths = useMemo(() => cardImageRefs(markdown).map((r) => r.path), [markdown]);
  const wanted = paths.join('\n');
  const [loaded, setLoaded] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const path of paths) {
      if (cache.has(key(boardId, path))) continue;
      void oide
        .invoke('artifacts.readFile', { id: boardId, path })
        .then((f) => {
          if (f.encoding !== 'base64') return;
          const url = `data:${cardImageMime(path)};base64,${f.data}`;
          rememberCardImage(boardId, path, url);
          if (live) setLoaded((m) => ({ ...m, [path]: url }));
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // `wanted` stands for `paths`; `version`: a file that was missing may be there after a save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, wanted, version]);
  // A path names its content, so which ones have a URL is all that can change: the same object until then.
  const have = paths.map((p) => (cache.has(key(boardId, p)) || loaded[p] ? '1' : '0')).join('');
  return useMemo(() => {
    const out: Record<string, string> = {};
    for (const path of paths) {
      const url = cache.get(key(boardId, path)) ?? loaded[path];
      if (url) out[path] = url;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, wanted, have]);
}
