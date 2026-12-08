import { ATTACHMENT_LIMITS, type MessageAttachment } from '@oide/protocol';

/**
 * Sketch (components/SketchDialog.tsx): a drawing made in an Excalidraw canvas and attached as a PNG
 * image, like a pasted screenshot. These helpers do not import Excalidraw, so the attachment state
 * and the tests can use them without loading the editor.
 */

/** Longest side of an exported sketch, in pixels. */
export const SKETCH_MAX_SIDE = 2000;
/** Scale for small drawings: twice the canvas size keeps thin lines and small labels crisp. */
export const SKETCH_MAX_SCALE = 2;
/** Space around the drawing in the exported image, in scene pixels. */
export const SKETCH_PADDING = 24;
/** Re-exports at a smaller scale before giving up on a sketch that will not fit `imageBytes`. */
const MAX_TRIES = 6;

/**
 * The Excalidraw scene behind a sketch attachment, kept in memory next to the attachment so Edit
 * sketch can reopen it. Opaque here (Excalidraw's own element and file types live in the dialog).
 */
export interface SketchScene {
  elements: readonly unknown[];
  files: Record<string, unknown>;
}

export interface ExportSize {
  width: number;
  height: number;
  scale: number;
}

/**
 * The pixel size for a drawing of `width` x `height` scene pixels (padding included): scaled up to
 * `SKETCH_MAX_SCALE`, down so the long side is at most `SKETCH_MAX_SIDE`, then by `factor` (a
 * shrink after an export came out too large).
 */
export function sketchExportSize(width: number, height: number, factor = 1): ExportSize {
  const long = Math.max(1, width, height);
  const scale = Math.min(SKETCH_MAX_SCALE, SKETCH_MAX_SIDE / long) * factor;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale };
}

/**
 * The next shrink factor after an export of `bytes` at `factor`, or `null` when it fits `limit`.
 * PNG size grows roughly with the pixel count, so the side shrinks by the square root of the excess,
 * with 10% to spare.
 */
export function shrinkFactor(factor: number, bytes: number, limit = ATTACHMENT_LIMITS.imageBytes): number | null {
  if (bytes <= limit) return null;
  return factor * Math.sqrt(limit / bytes) * 0.9;
}

/**
 * Exports a sketch that fits `limit`: `render` gets a `getDimensions` for Excalidraw's `exportToBlob`
 * and returns the PNG. Too large: export again smaller (at most a few times), then throw for the user.
 */
export async function exportFittingSketch(
  render: (getDimensions: (width: number, height: number) => ExportSize) => Promise<Blob>,
  limit = ATTACHMENT_LIMITS.imageBytes,
): Promise<Blob> {
  let factor = 1;
  for (let i = 0; i < MAX_TRIES; i++) {
    const f = factor;
    const blob = await render((w, h) => sketchExportSize(w, h, f));
    const next = shrinkFactor(factor, blob.size, limit);
    if (next === null) return blob;
    factor = next;
  }
  throw new Error('The sketch is too large to attach as an image. Draw less, or split it into two sketches.');
}

/** `sketch.png`, then `sketch-2.png`, `sketch-3.png`, …: the first name no pending attachment has. */
export function nextSketchName(current: readonly MessageAttachment[]): string {
  const names = new Set(current.map((a) => a.name));
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'sketch.png' : `sketch-${n}.png`;
    if (!names.has(name)) return name;
  }
}
