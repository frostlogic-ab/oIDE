import { describe, expect, it } from 'vitest';
import {
  decodeBase64,
  imageExt,
  matchesImageExt,
  READABLE_IMAGE_EXTS,
  WRITABLE_IMAGE_EXTS,
} from './image-files.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50]);
const ICO = Uint8Array.from([0, 0, 1, 0, 1, 0, 16, 16]);

describe('image files', () => {
  it('reads raster images but never SVG, and writes only what the tools encode', () => {
    expect(imageExt('a/B.PNG')).toBe('png');
    expect(imageExt('Makefile')).toBe('');
    expect(READABLE_IMAGE_EXTS.has('ico')).toBe(true);
    expect(READABLE_IMAGE_EXTS.has('svg')).toBe(false);
    expect(WRITABLE_IMAGE_EXTS.has('gif')).toBe(false);
    expect(WRITABLE_IMAGE_EXTS.has('webp')).toBe(true);
  });

  it('checks the bytes against the extension', () => {
    expect(matchesImageExt('png', PNG)).toBe(true);
    expect(matchesImageExt('jpg', JPEG)).toBe(true);
    expect(matchesImageExt('jpeg', JPEG)).toBe(true);
    expect(matchesImageExt('webp', WEBP)).toBe(true);
    expect(matchesImageExt('ico', ICO)).toBe(true);
    expect(matchesImageExt('png', JPEG)).toBe(false);
    expect(matchesImageExt('ico', Uint8Array.from([0, 0, 1, 0, 0, 0]))).toBe(false);
    expect(
      matchesImageExt('webp', Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x41, 0x56, 0x49, 0x20])),
    ).toBe(false);
    expect(matchesImageExt('js', new TextEncoder().encode('alert(1)'))).toBe(false);
    expect(matchesImageExt('png', new Uint8Array())).toBe(false);
  });

  it('decodes strict base64 only', () => {
    expect(decodeBase64(Buffer.from(PNG).toString('base64'))?.equals(Buffer.from(PNG))).toBe(true);
    expect(decodeBase64('')).toBeUndefined();
    expect(decodeBase64('abc')).toBeUndefined();
    expect(decodeBase64('ab$=')).toBeUndefined();
    expect(decodeBase64('data:image/png;base64,AAAA')).toBeUndefined();
  });
});
