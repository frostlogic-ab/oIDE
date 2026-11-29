import { describe, expect, it } from 'vitest';
import { LineSplitter } from './driver.js';

function split(chunks: string[]): string[] {
  const s = new LineSplitter();
  const lines: string[] = [];
  for (const c of chunks) s.push(c, (l) => lines.push(l));
  s.end((l) => lines.push(`end:${l}`));
  return lines;
}

describe('LineSplitter', () => {
  it('splits lines inside one chunk and hands out the unfinished tail at the end', () => {
    expect(split(['a\nb\nc'])).toEqual(['a', 'b', 'end:c']);
  });

  it('joins a line that arrives over many chunks', () => {
    const big = 'x'.repeat(10_000);
    const chunks: string[] = [];
    for (let i = 0; i < big.length; i += 64) chunks.push(big.slice(i, i + 64));
    chunks.push('\nnext\n');
    expect(split(chunks)).toEqual([big, 'next']);
  });

  it('handles chunks that end exactly at a line end, empty lines and empty chunks', () => {
    expect(split(['one\n', '', '\n', 'two', '\r\n'])).toEqual(['one', '', 'two\r']);
  });

  it('keeps the lines after one whose callback threw, for the next chunk', () => {
    const s = new LineSplitter();
    expect(() =>
      s.push('a\nb\nc', () => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    const lines: string[] = [];
    s.push('d\n', (l) => lines.push(l));
    s.end((l) => lines.push(`end:${l}`));
    expect(lines).toEqual(['b', 'cd']);
  });

  it('end empties the buffer', () => {
    const s = new LineSplitter();
    const lines: string[] = [];
    s.push('partial', () => {});
    s.end((l) => lines.push(l));
    s.end((l) => lines.push(l));
    expect(lines).toEqual(['partial']);
  });
});
