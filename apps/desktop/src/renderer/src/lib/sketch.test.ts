import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, type MessageAttachment } from '@oide/protocol';
import { exportFittingSketch, nextSketchName, shrinkFactor, SKETCH_MAX_SCALE, SKETCH_MAX_SIDE, sketchExportSize } from './sketch';

describe('sketchExportSize', () => {
  it('doubles a small drawing for crisp lines', () => {
    expect(sketchExportSize(400, 300)).toEqual({ width: 800, height: 600, scale: SKETCH_MAX_SCALE });
  });

  it('keeps the long side at most SKETCH_MAX_SIDE', () => {
    const wide = sketchExportSize(5000, 1000);
    expect(wide.width).toBe(SKETCH_MAX_SIDE);
    expect(wide.height).toBe(400);
    const tall = sketchExportSize(800, 3200);
    expect(tall.height).toBe(SKETCH_MAX_SIDE);
    expect(tall.width).toBe(500);
  });

  it('shrinks further by the factor', () => {
    expect(sketchExportSize(5000, 1000, 0.5)).toMatchObject({ width: 1000, height: 200 });
  });
});

describe('shrinkFactor', () => {
  it('is null when the export fits', () => {
    expect(shrinkFactor(1, ATTACHMENT_LIMITS.imageBytes)).toBeNull();
  });

  it('shrinks the side by the square root of the excess, with room to spare', () => {
    const f = shrinkFactor(1, ATTACHMENT_LIMITS.imageBytes * 4)!;
    expect(f).toBeCloseTo(0.45);
  });
});

describe('exportFittingSketch', () => {
  /** A fake PNG export whose size grows with the pixel count (bytes per pixel), as a PNG roughly does. */
  const render = (bytesPerPixel: number, sizes: number[], drawing = { width: 1500, height: 1000 }) => async (getDimensions: (w: number, h: number) => { width: number; height: number }) => {
    const { width, height } = getDimensions(drawing.width, drawing.height);
    sizes.push(Math.max(width, height));
    return { size: Math.round(width * height * bytesPerPixel) } as Blob;
  };

  it('exports once when the first export fits', async () => {
    const sides: number[] = [];
    const blob = await exportFittingSketch(render(0.5, sides));
    expect(sides).toEqual([SKETCH_MAX_SIDE]);
    expect(blob.size).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageBytes);
  });

  it('scales an export larger than imageBytes down before it is added', async () => {
    const sides: number[] = [];
    // 2000 x 1333 at 4 bytes a pixel is about 10.7 MB: over the 5 MB limit.
    const blob = await exportFittingSketch(render(4, sides));
    expect(sides.length).toBeGreaterThan(1);
    expect(sides[1]!).toBeLessThan(sides[0]!);
    expect(blob.size).toBeLessThanOrEqual(ATTACHMENT_LIMITS.imageBytes);
  });

  it('gives up with a message when it never fits', async () => {
    await expect(exportFittingSketch(async () => ({ size: ATTACHMENT_LIMITS.imageBytes + 1 }) as Blob)).rejects.toThrow(/too large/);
  });
});

describe('nextSketchName', () => {
  const img = (name: string): MessageAttachment => ({ kind: 'image', mediaType: 'image/png', dataBase64: 'AA==', name });
  it('starts at sketch.png and fills the first free number', () => {
    expect(nextSketchName([])).toBe('sketch.png');
    expect(nextSketchName([img('sketch.png')])).toBe('sketch-2.png');
    expect(nextSketchName([img('sketch.png'), img('sketch-3.png')])).toBe('sketch-2.png');
    expect(nextSketchName([img('Pasted image 1.png')])).toBe('sketch.png');
  });
});
