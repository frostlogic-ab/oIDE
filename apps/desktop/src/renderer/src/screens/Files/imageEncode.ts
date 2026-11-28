/**
 * The image tools' encoder: crop, resize and re-encode an `<img>` on a canvas, all in the renderer
 * (no native image library, nothing leaves the machine). Re-encoding drops metadata (EXIF, GPS,
 * colour profiles), which is part of "Optimize for web". Large reductions step down by halves so
 * the result stays sharp; JPEG gets a white ground (it has no transparency).
 */
import { encodeIco, FORMAT_MIME, type ImageFormat, type Rect } from './imageFiles';

export interface EncodePlan {
  /** Source rectangle, in the image's own pixels. */
  crop: Rect;
  /** Output size in pixels. */
  width: number;
  height: number;
  format: ImageFormat;
  /** 1-100, for JPEG and WebP. */
  quality: number;
}

/** Largest canvas side the tools use (Chromium refuses much bigger canvases). */
export const MAX_SIDE = 8192;

export interface SourceImage {
  img: HTMLImageElement;
  /** The image's own size (an SVG without one gets a default from its viewBox). */
  width: number;
  height: number;
  /** SVG: rasterised at the output's scale, so a vector stays sharp when enlarged. */
  vector: boolean;
}

function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = c.getContext('2d');
  if (!g) throw new Error('This system cannot draw images (no 2D canvas).');
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  return g;
}

/** The pixels to crop from: the image itself, or a vector drawn at `scale` times its size. */
function sourceCanvas(src: SourceImage, scale: number): { from: CanvasImageSource; k: number } {
  if (!src.vector) return { from: src.img, k: 1 };
  const k = Math.max(0.01, Math.min(scale, MAX_SIDE / Math.max(src.width, src.height)));
  const c = canvas(Math.max(1, Math.round(src.width * k)), Math.max(1, Math.round(src.height * k)));
  ctx2d(c).drawImage(src.img, 0, 0, c.width, c.height);
  return { from: c, k };
}

/** Draws the plan onto a canvas of the output size. */
export function draw(src: SourceImage, plan: EncodePlan): HTMLCanvasElement {
  const { crop, width, height } = plan;
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE)
    throw new Error(`The size must be between 1 and ${MAX_SIDE} pixels a side.`);
  const { from, k } = sourceCanvas(src, Math.max(width / crop.w, height / crop.h));
  let cur: CanvasImageSource = from;
  let sx = crop.x * k;
  let sy = crop.y * k;
  let sw = crop.w * k;
  let sh = crop.h * k;
  // Halve until one step away from the target: a single big downscale aliases.
  while (sw / 2 >= width && sh / 2 >= height && sw > 2 && sh > 2) {
    const c = canvas(Math.round(sw / 2), Math.round(sh / 2));
    ctx2d(c).drawImage(cur, sx, sy, sw, sh, 0, 0, c.width, c.height);
    cur = c;
    sx = 0;
    sy = 0;
    sw = c.width;
    sh = c.height;
  }
  const out = canvas(width, height);
  const g = ctx2d(out);
  if (plan.format === 'jpeg') {
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, width, height);
  }
  g.drawImage(cur, sx, sy, sw, sh, 0, 0, width, height);
  return out;
}

function toBlob(c: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('The image could not be encoded.'))), mime, quality);
    } catch (err) {
      // A tainted canvas (an SVG with <foreignObject>) refuses to export.
      reject(
        err instanceof Error && err.name === 'SecurityError'
          ? new Error('This image cannot be exported (it embeds HTML content).')
          : err,
      );
    }
  });
}

/** The plan's output file bytes. */
export async function encodeImage(src: SourceImage, plan: EncodePlan): Promise<Uint8Array> {
  const c = draw(src, plan);
  const lossy = plan.format === 'jpeg' || plan.format === 'webp';
  const blob = await toBlob(
    c,
    FORMAT_MIME[plan.format],
    lossy ? Math.min(1, Math.max(0.01, plan.quality / 100)) : undefined,
  );
  if (blob.type && blob.type !== FORMAT_MIME[plan.format])
    throw new Error(`This system cannot write ${plan.format.toUpperCase()} images.`);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return plan.format === 'ico' ? encodeIco(bytes, plan.width, plan.height) : bytes;
}

/** The image's own size; for an SVG without one, its viewBox (or a square) at 512 px on the long side. */
export function intrinsicSize(img: HTMLImageElement, svgSource?: string): { width: number; height: number } {
  // The root <svg> tag: without its own width and height the browser's natural size is a guess.
  const root = svgSource ? (/<svg\b[^>]*>/i.exec(svgSource)?.[0] ?? '') : '';
  const sized = !svgSource || (/\swidth\s*=/i.test(root) && /\sheight\s*=/i.test(root));
  if (sized && img.naturalWidth > 0 && img.naturalHeight > 0)
    return { width: img.naturalWidth, height: img.naturalHeight };
  const vb = /viewBox\s*=\s*["']\s*[-\d.e]+[\s,]+[-\d.e]+[\s,]+([\d.e]+)[\s,]+([\d.e]+)\s*["']/i.exec(root);
  const w = vb ? Number(vb[1]) : 1;
  const h = vb ? Number(vb[2]) : 1;
  if (!(w > 0 && h > 0)) return { width: 512, height: 512 };
  const s = 512 / Math.max(w, h);
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}
