import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  clampRect,
  encodeIco,
  fitAspect,
  fitWithin,
  formatBytes,
  formatOfPath,
  imageDataUrl,
  isRasterImagePath,
  isSvgPath,
  keepAspect,
  outputName,
  svgDataUrl,
} from './imageFiles';
import { previewKindOf } from './markdownLinks';

describe('image files', () => {
  it('knows which files open as images and which have a rendered view', () => {
    for (const p of ['a.png', 'b/C.JPG', 'x.jpeg', 'x.gif', 'x.webp', 'x.avif', 'x.bmp', 'favicon.ico'])
      expect(isRasterImagePath(p)).toBe(true);
    expect(isRasterImagePath('logo.svg')).toBe(false);
    expect(isRasterImagePath('png.ts')).toBe(false);
    expect(isSvgPath('assets/Logo.SVG')).toBe(true);
    expect(previewKindOf('README.md')).toBe('markdown');
    expect(previewKindOf('logo.svg')).toBe('svg');
    expect(previewKindOf('a.png')).toBeUndefined();
  });

  it('builds data URLs; SVG source is URL-encoded, never inlined as markup', () => {
    expect(imageDataUrl('a/b.webp', 'AAAA')).toBe('data:image/webp;base64,AAAA');
    expect(imageDataUrl('favicon.ico', 'AAAA')).toBe('data:image/x-icon;base64,AAAA');
    const url = svgDataUrl('<svg onload="x()"><script>alert(1)</script></svg>');
    expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(url).not.toContain('<');
  });

  it('maps files to the formats the tools write back', () => {
    expect(formatOfPath('a.JPG')).toBe('jpeg');
    expect(formatOfPath('a.png')).toBe('png');
    expect(formatOfPath('a.ico')).toBe('ico');
    expect(formatOfPath('a.gif')).toBeUndefined();
    expect(formatOfPath('a.svg')).toBeUndefined();
  });

  it('keeps crops inside the image, fits aspect ratios and sizes', () => {
    expect(clampRect({ x: -5, y: 3.4, w: 500, h: 0 }, 100, 50)).toEqual({ x: 0, y: 3, w: 100, h: 1 });
    expect(clampRect({ x: 120, y: 60, w: 10, h: 10 }, 100, 50)).toEqual({ x: 99, y: 49, w: 1, h: 1 });
    expect(fitAspect({ x: 0, y: 0, w: 200, h: 100 }, 1)).toEqual({ x: 50, y: 0, w: 100, h: 100 });
    expect(fitAspect({ x: 0, y: 0, w: 160, h: 200 }, 16 / 9)).toEqual({ x: 0, y: 55, w: 160, h: 90 });
    expect(fitWithin(4000, 3000, 1920)).toEqual({ w: 1920, h: 1440 });
    expect(fitWithin(100, 50, 1920)).toEqual({ w: 100, h: 50 });
    expect(keepAspect(960, 1920, 1080)).toBe(540);
  });

  it('names an edited copy next to the original', () => {
    expect(outputName('assets/logo.png', 'png')).toBe('assets/logo-edited.png');
    expect(outputName('assets/logo.png', 'webp')).toBe('assets/logo.webp');
    expect(outputName('photo.JPG', 'jpeg')).toBe('photo-edited.jpg');
    expect(outputName('logo.svg', 'png')).toBe('logo.png');
    const taken = new Set(['logo-edited.png', 'logo-edited-2.png']);
    expect(outputName('logo.png', 'png', (p) => taken.has(p))).toBe('logo-edited-3.png');
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
  });

  it('wraps a PNG in an ICO container', () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const ico = encodeIco(png, 256, 32);
    const v = new DataView(ico.buffer);
    expect([v.getUint16(0, true), v.getUint16(2, true), v.getUint16(4, true)]).toEqual([0, 1, 1]);
    expect(ico[6]).toBe(0); // 256 is stored as 0
    expect(ico[7]).toBe(32);
    expect(v.getUint16(12, true)).toBe(32);
    expect(v.getUint32(14, true)).toBe(png.length);
    expect(v.getUint32(18, true)).toBe(22);
    expect([...ico.subarray(22)]).toEqual([...png]);
    expect(() => encodeIco(png, 512, 512)).toThrow(/at most 256/);
  });

  it('encodes large byte arrays to base64', () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    const back = Uint8Array.from(atob(bytesToBase64(bytes)), (c) => c.charCodeAt(0));
    expect(back).toEqual(bytes);
  });
});
