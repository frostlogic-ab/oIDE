import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex, sha256HexBytes } from './sha256.js';

describe('sha256Hex', () => {
  it('matches node:crypto on known vectors, padding edges and non-ASCII text', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const samples = ['a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), 'x'.repeat(50_000), "Won't do · Café 🚀 日本語", JSON.stringify(['T', 'B\n'.repeat(999), ['c_1']])];
    for (const s of samples) expect(sha256Hex(s)).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
  });

  it('hashes bytes as node:crypto does (card image names)', () => {
    const bytes = new Uint8Array(200_003).map((_, i) => (i * 31) & 0xff);
    expect(sha256HexBytes(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(sha256HexBytes(new Uint8Array())).toBe(sha256Hex(''));
  });
});
