import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { VisibleText, visibleText } from './visibleText';

describe('visibleText', () => {
  it.each([
    ['plain text, with ümlauts and 漢字', 'plain text, with ümlauts and 漢字'],
    ['a\u202Eb\u2066c\u200Fd', 'a[U+202E]b[U+2066]c[U+200F]d'],
    ['a\u0000b\tc\rd\u001B[31m', 'a[U+0000]b[U+0009]c[U+000D]d[U+001B][31m'],
    ['zero\u200Bwidth\uFEFF\u00AD', 'zero[U+200B]width[U+FEFF][U+00AD]'],
    ['no-break\u00A0space\u3000wide', 'no-break[U+00A0]space[U+3000]wide'],
    ['tag \u{E0041}\u{E0042}', 'tag [U+E0041][U+E0042]'],
    ['half \uD800', 'half [U+D800]'],
    ['two\nlines', 'two\nlines'],
    // What an emoji is made of stays; the same sign after a letter does not.
    ['⚠️ 👩‍💻 a\uFE0F b\u200Dc', '⚠️ 👩‍💻 a[U+FE0F] b[U+200D]c'],
  ])('%j', (text, shown) => {
    expect(visibleText(text)).toBe(shown);
  });

  it('a command reads left to right and shows its line breaks; other text cannot turn what is around it', () => {
    const code = renderToStaticMarkup(<VisibleText text={'npm test\nrm -rf x'} code />);
    expect(code).toMatch(/^<bdi dir="ltr" class="\[unicode-bidi:isolate-override\]">npm test<span[^>]*>↵<\/span>\nrm -rf x<\/bdi>$/);
    expect(renderToStaticMarkup(<VisibleText text="שלום" />)).toBe('<bdi dir="auto">שלום</bdi>');
  });
});
