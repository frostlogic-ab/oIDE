import { describe, expect, it } from 'vitest';
import { aroundChanges, type Seg } from './searchModel';

describe('aroundChanges', () => {
  const text = (segs: Seg[]) => segs.map((s) => s.text).join('|');
  it('keeps the text beside each change and the changes whole', () => {
    const segs: Seg[] = [{ text: 'a'.repeat(50) }, { text: 'old name that is long', hit: true }, { text: 'b'.repeat(50) }, { text: 'x', added: true }, { text: 'c'.repeat(50) }];
    expect(text(aroundChanges(segs, 4))).toBe('…aaaa|old name that is long|bbbb…bbbb|x|cccc…');
  });
  it('leaves short text and lines without a change alone', () => {
    const short: Seg[] = [{ text: 'const ' }, { text: 'a', hit: true }, { text: ' = 1;' }];
    expect(aroundChanges(short, 6)).toEqual(short);
    expect(aroundChanges([{ text: 'z'.repeat(90) }], 4)).toEqual([{ text: 'z'.repeat(90) }]);
  });
});
