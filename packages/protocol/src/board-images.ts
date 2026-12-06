/**
 * Images in kanban cards (kanban-boards.md › Images): a screenshot pasted into a card's description is
 * a file of the board artifact, `images/<sha256 of its bytes>.<png|jpg|gif|webp>`, referenced from the
 * Markdown as `![Screenshot](images/<hash>.png)`. The name is the content's hash, so a card's text names
 * its images exactly: the approval hash of the body (ADR 0037) covers the pictures too, and a file that
 * does not hash to its name is never shown to an agent.
 */
import { z } from 'zod';
import { sha256HexBytes } from './sha256.js';
import type { KanbanBoard } from './board.js';

/** Image types a card takes, by extension. */
export const CARD_IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' } as const;
export type CardImageExt = keyof typeof CARD_IMAGE_TYPES;

export const CARD_IMAGE_LIMITS = {
  /** 3.75 MiB: its base64 is 5 MiB, the most the model takes for one image. */
  bytes: 3_932_160,
  /** New images in one save of the board. */
  perSave: 10,
  /** Images `board_read` returns for one card (the rest are listed). */
  toAgent: 10,
} as const;

/** The folder of the board artifact that holds card images. */
export const CARD_IMAGE_DIR = 'images';
const PATH_RE = /^images\/[0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;

export function isCardImagePath(p: string): boolean {
  return typeof p === 'string' && PATH_RE.test(p);
}

export const CardImagePath = z.string().regex(PATH_RE, 'Not a card image path (images/<sha256>.png|jpg|gif|webp)');

/** The base64 of a card image (at most `CARD_IMAGE_LIMITS.bytes` once decoded). */
const MAX_BASE64 = Math.ceil(CARD_IMAGE_LIMITS.bytes / 3) * 4;
export const CardImageUpload = z.object({
  path: CardImagePath,
  data: z
    .string()
    .min(4)
    .max(MAX_BASE64)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Not base64'),
});
export type CardImageUpload = z.infer<typeof CardImageUpload>;

/** The image type of `bytes` by its signature, or undefined (not an image a card takes). */
export function cardImageType(bytes: Uint8Array): CardImageExt | undefined {
  const at = (i: number, ...v: number[]) => v.every((x, k) => bytes[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  return undefined;
}

export function cardImageMime(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1) as CardImageExt;
  return CARD_IMAGE_TYPES[ext] ?? 'application/octet-stream';
}

/** The path a card image is stored under: its type and the hash of its bytes. */
export function cardImagePath(bytes: Uint8Array): string | undefined {
  const ext = cardImageType(bytes);
  return ext ? `${CARD_IMAGE_DIR}/${sha256HexBytes(bytes)}.${ext}` : undefined;
}

/** Why `bytes` cannot be the card image `path`, or null when they can: too large, not that type, or not that hash. */
export function cardImageProblem(path: string, bytes: Uint8Array): string | null {
  if (!isCardImagePath(path)) return `${path} is not a card image path.`;
  if (bytes.length > CARD_IMAGE_LIMITS.bytes) return `${path} is larger than ${(CARD_IMAGE_LIMITS.bytes / 1024 / 1024).toFixed(2)} MB.`;
  if (cardImagePath(bytes) !== path) return `${path} does not hold the image its name says (type or content differ).`;
  return null;
}

/** The Markdown that shows a card image. */
export function cardImageMarkdown(path: string, alt = 'Screenshot'): string {
  return `![${alt.replace(/[[\]\n\r]/g, ' ').trim() || 'Screenshot'}](${path})`;
}

const REF_RE = /!\[([^\]\n]{0,500})\]\(\s*<?(images\/[0-9a-f]{64}\.(?:png|jpg|gif|webp))>?(?:\s+"[^"\n]{0,500}")?\s*\)/g;

/**
 * The card images a Markdown text shows, in order, each once (`alt` from its first use). Text in code
 * fences (``` or ~~~) is skipped: an image there is an example, not a picture of the card.
 */
export function cardImageRefs(markdown: string): Array<{ path: string; alt: string }> {
  const out: Array<{ path: string; alt: string }> = [];
  const seen = new Set<string>();
  let fence: string | null = null;
  for (const line of markdown.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f && (fence === null || (f[0] === fence[0] && f.length >= fence.length))) {
      fence = fence === null ? f : null;
      continue;
    }
    if (fence !== null) continue;
    for (const m of line.matchAll(REF_RE)) {
      const path = m[2]!;
      if (seen.has(path)) continue;
      seen.add(path);
      out.push({ path, alt: m[1]!.trim() });
    }
  }
  return out;
}

/** Every card image some card of the board shows: the others are dropped from the board's next version. */
export function boardImagePaths(board: KanbanBoard): Set<string> {
  const all = new Set<string>();
  for (const c of board.cards) for (const r of cardImageRefs(c.body)) all.add(r.path);
  return all;
}
