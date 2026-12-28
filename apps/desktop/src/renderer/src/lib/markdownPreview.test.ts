import { describe, expect, it } from 'vitest';
import { markdownPreview } from './markdownPreview';

describe('markdownPreview', () => {
  it.each([
    ['The **checkout** now reads the _new_ header.', 'The checkout now reads the new header.'],
    ['## Done\n\nSee [the guide](https://example.com/a) and `src/a_b.ts`.', 'Done See the guide and src/a_b.ts.'],
    ['Three things:\n\n- **One**\n- two\n  - nested `x`\n\n1. first\n2. second', 'Three things: • One • two • nested x 1. first 2. second'],
    ['- [x] Tests\n- [ ] Docs', '• Tests • Docs'],
    ['Run:\n\n```sh\npnpm test\npnpm lint\n```\n\n> quoted **text**', 'Run: pnpm test pnpm lint quoted text'],
    ['| File | Lines |\n| --- | --- |\n| `a.ts` | 3 |', 'File · Lines a.ts · 3'],
    ['one  \ntwo\nthree\n\n---\n\nfour', 'one two three four'],
    ['Use the <Button> component when a < b && c, 2 * 3 * 4', 'Use the <Button> component when a < b && c, 2 * 3 * 4'],
    ['Show it open or folded?', 'Show it open or folded?'],
    ['', ''],
  ])('%j reads %j', (source, words) => {
    expect(markdownPreview(source)).toBe(words);
  });

  it('reads only the start of a long message', () => {
    expect(markdownPreview('word '.repeat(100_000)).length).toBeLessThan(2001);
  });
});
