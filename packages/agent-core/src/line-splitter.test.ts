import { describe, expect, it } from 'vitest';
import { LineSplitter } from './driver.js';

function split(chunks: string[]): { lines: string[]; rest: string } {
  const s = new LineSplitter();
  const lines: string[] = [];
  for (const c of chunks) s.push(c, (l) => lines.push(l));
  return { lines, rest: s.flush() };
}

describe('LineSplitter', () => {
  it('splits lines inside one chunk and keeps the unfinished tail', () => {
    expect(split(['a\nb\nc'])).toEqual({ lines: ['a', 'b'], rest: 'c' });
  });

  it('joins a line that arrives over many chunks', () => {
    const big = 'x'.repeat(10_000);
    const chunks: string[] = [];
    for (let i = 0; i < big.length; i += 64) chunks.push(big.slice(i, i + 64));
    chunks.push('\nnext\n');
    expect(split(chunks)).toEqual({ lines: [big, 'next'], rest: '' });
  });

  it('handles chunks that end exactly at a line end, empty lines and empty chunks', () => {
    expect(split(['one\n', '', '\n', 'two', '\r\n'])).toEqual({ lines: ['one', '', 'two\r'], rest: '' });
  });

  it('flush empties the buffer', () => {
    const s = new LineSplitter();
    s.push('partial', () => {});
    expect(s.flush()).toBe('partial');
    expect(s.flush()).toBe('');
  });
});
