/**
 * The Insert tools and Assets (screen-artifacts.md › Insert and Assets), pure helpers: the fixed
 * template each tool writes, an image picked from disk read into a pending asset (`assets/<name>`,
 * renamed `<name>-2` when the design or the pending edits have that name already), and the blocks
 * Assets lists: the saved version's, with the pending Make a block edits applied.
 */
import { DESIGN_ASSET_LIMITS, DESIGN_INSERT_TEMPLATES, designAssetName, freeAssetPath, type DesignBlock, type DesignInsertTemplate } from '@oide/protocol';
import { effectiveEdits, fileOfSrc, type EditStep, type PendingAsset } from './designEdits';

/** The tools of the toolbar's Insert group, in order: what they write, their label and key. */
export const INSERT_TOOLS: ReadonlyArray<{ what: DesignInsertTemplate | 'image'; label: string; key?: string }> = [
  { what: 'frame', label: 'Frame', key: 'F' },
  { what: 'text', label: 'Text', key: 'T' },
  { what: 'image', label: 'Image' },
  { what: 'button', label: 'Button' },
  { what: 'input', label: 'Input' },
  { what: 'divider', label: 'Divider' },
];

export const templateOf = (what: DesignInsertTemplate): string => DESIGN_INSERT_TEMPLATES[what];

/** The image files a picker offers. */
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml';

/** The new images the pending steps carry (their paths are taken). */
export function pendingAssets(steps: readonly EditStep[]): PendingAsset[] {
  const out: PendingAsset[] = [];
  for (const s of steps)
    for (const e of s.edits) {
      const st = e.structure;
      if (st && (st.op === 'insert' || st.op === 'image') && st.asset) out.push(st.asset);
    }
  return out;
}

/**
 * A picked image as a pending asset, or why it cannot be one (not an image, too large). `taken`: the
 * design's files and the pending assets' paths.
 */
export async function readImage(file: File, taken: Iterable<string>): Promise<PendingAsset | { error: string }> {
  const name = designAssetName(file.name);
  if (!name) return { error: `${file.name} is not an image the design can use (PNG, JPEG, GIF, WebP, AVIF or SVG).` };
  if (file.size > DESIGN_ASSET_LIMITS.bytes) return { error: `${file.name} is larger than ${DESIGN_ASSET_LIMITS.bytes / 1024 / 1024} MB.` };
  if (!file.size) return { error: `${file.name} is empty.` };
  const url = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    r.readAsDataURL(file);
  });
  const m = /^data:([^;,]*)(?:;[^,]*)?;base64,(.*)$/s.exec(url);
  if (!m) return { error: `Could not read ${file.name}.` };
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const type = /^image\/(png|jpeg|gif|webp|avif|svg\+xml)$/.test(m[1]!) ? m[1]! : ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
  return { path: freeAssetPath(name, taken), data: m[2]!, type };
}

/**
 * Assets › Blocks: the saved version's blocks, with the pending Make a block edits applied (a new
 * block is listed at once; one unmarked goes). A pending block has no copy to show yet: the frame
 * clones it on its own page.
 */
export function blocksWithPending(saved: readonly DesignBlock[], steps: readonly EditStep[]): DesignBlock[] {
  const out = new Map(saved.map((b) => [b.src, b]));
  for (const e of effectiveEdits(steps)) {
    const s = e.structure;
    if (s?.op !== 'block' || !e.src || !e.writable) continue;
    if (!s.name) out.delete(e.src);
    else out.set(e.src, { ...(out.get(e.src) ?? { file: fileOfSrc(e.src), src: e.src, tag: tagOf(e.selector) }), name: s.name });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const tagOf = (selector: string) => /([a-z][\w-]*)(?:[#.:[][^>]*)?$/i.exec(selector.split('>').at(-1)?.trim() ?? '')?.[1]?.toLowerCase() ?? 'div';
