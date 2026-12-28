import { describe, expect, it } from 'vitest';
import { findLinks } from './terminalLinks';
import { controlChar } from './touchKeys';

const COLS = 20;
/** Rows of 20 columns; one that starts with `↪` goes on from the row before it. */
const urls = (...rows: string[]) =>
  findLinks(
    rows.map((r) => ({ text: r.replace(/^↪/, '').padEnd(COLS), wrapped: r.startsWith('↪') })),
    COLS,
  ).map((l) => l.url);

describe('findLinks', () => {
  it('finds a link in a sentence, without its punctuation', () => {
    expect(urls('see http://a.io/x.')).toEqual(['http://a.io/x']);
    expect(urls('(http://a.io/x)')).toEqual(['http://a.io/x']);
    expect(urls('http://a.io/x_(y)')).toEqual(['http://a.io/x_(y)']);
    expect(urls('http://a.io http://b')).toEqual(['http://a.io', 'http://b']);
  });

  it('joins what xterm wrapped, from the middle of a row and with the scheme cut in two', () => {
    expect(urls('open this: https://a', '↪.io/1234567890123456', '↪7890 now')).toEqual(['https://a.io/12345678901234567890']);
    expect(urls('open this one: https', '↪://a.io/x')).toEqual(['https://a.io/x']);
  });

  it('joins what the program broke at the width, and says where it stands', () => {
    const [link] = findLinks([{ text: 'https://a.io/1234567', wrapped: false }, { text: '89012345678901234567', wrapped: false }, { text: '890                 ', wrapped: false }, { text: 'Paste code here:    ', wrapped: false }], COLS);
    expect(link).toEqual({ url: 'https://a.io/123456789012345678901234567890'.slice(0, 43), parts: [{ row: 0, from: 0, to: 20 }, { row: 1, from: 0, to: 20 }, { row: 2, from: 0, to: 3 }] });
  });

  it('does not join the next line to a link that ends before the edge, a sentence, or another link', () => {
    expect(urls('https://a.io/1234', 'done')).toEqual(['https://a.io/1234']);
    expect(urls('https://a.io/1234567', 'all done')).toEqual(['https://a.io/1234567']);
    expect(urls('https://a.io/1234567', 'https://b.io')).toEqual(['https://a.io/1234567', 'https://b.io']);
  });
});

describe('controlChar', () => {
  it('gives the control character of a key, and leaves one that has none', () => {
    expect(['a', 'C', 'z', '[', ' ', '\x7f', 'é'].map(controlChar)).toEqual(['\x01', '\x03', '\x1a', '\x1b', '\0', '\b', 'é']);
  });
});
