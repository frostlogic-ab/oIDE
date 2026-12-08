// @vitest-environment jsdom
/** Doc Markdown (markdown.ts): heading ids the Outline jumps to, and tables in a box that scrolls. */
import { describe, expect, it } from 'vitest';
import { docHeadings, renderMarkdown } from './markdown';

const parse = (html: string) => {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
};

describe('heading ids', () => {
  it('gives each heading a stable, prefixed id, numbering repeats', () => {
    const div = parse(renderMarkdown('# Design **rules**\n\n## 1.1 Web `fonts` & icons\n\n## Title\n\n## Title\n\n> ### In a quote'));
    expect([...div.querySelectorAll('h1, h2, h3')].map((h) => h.id)).toEqual(['oide-h-design-rules', 'oide-h-11-web-fonts-icons', 'oide-h-title', 'oide-h-title-1', 'oide-h-in-a-quote']);
    // The markup inside a heading stays.
    expect(div.querySelector('h1 strong')?.textContent).toBe('rules');
  });

  it('lists the same headings and ids as the rendered doc, without front matter', () => {
    const src = '---\ntitle: x\n---\n# Design rules\n\nText.\n\n## Slate\n\n## Slate\n\n### [Amber](https://example.com) `#F2C078`\n\n```\n# not a heading\n```';
    const ids = [...parse(renderMarkdown(src)).querySelectorAll('h1, h2, h3')].map((h) => h.id);
    const headings = docHeadings(src);
    expect(headings.map((h) => h.id)).toEqual(ids);
    expect(headings).toEqual([
      { id: 'oide-h-design-rules', depth: 1, text: 'Design rules' },
      { id: 'oide-h-slate', depth: 2, text: 'Slate' },
      { id: 'oide-h-slate-1', depth: 2, text: 'Slate' },
      { id: 'oide-h-amber-f2c078', depth: 3, text: 'Amber #F2C078' },
    ]);
  });

  it('starts numbering afresh for each doc', () => {
    renderMarkdown('# A');
    expect(parse(renderMarkdown('# A')).querySelector('h1')?.id).toBe('oide-h-a');
    expect(parse(renderMarkdown('# A', { images: {} })).querySelector('h1')?.id).toBe('oide-h-a');
  });
});

describe('inline code', () => {
  it('can break a path after / and _ and before . (the text stays the same), never inside fenced code', () => {
    const div = parse(renderMarkdown('See `packages/ui/src/app_shell.tsx` and `a<b>`.\n\n```\npackages/ui/src/tokens.css\n```'));
    const [path, tag] = [...div.querySelectorAll('p code')];
    expect(path!.innerHTML).toBe('packages/<wbr>ui/<wbr>src/<wbr>app_<wbr>shell<wbr>.tsx');
    expect(path!.textContent).toBe('packages/ui/src/app_shell.tsx');
    expect(tag!.textContent).toBe('a<b>');
    expect(div.querySelector('pre code')?.innerHTML).toBe('packages/ui/src/tokens.css\n');
  });
});

describe('tables', () => {
  it('sit in an outer box and a scrolling box, in docs and card bodies', () => {
    const src = '| Token | Source |\n| --- | --- |\n| `ground` | `packages/ui/src/tokens.css` |';
    for (const html of [renderMarkdown(src), renderMarkdown(src, { images: {} })]) {
      const table = parse(html).querySelector('table')!;
      expect(table.parentElement?.className).toBe('oide-md-table-scroll');
      expect(table.parentElement?.parentElement?.className).toBe('oide-md-table');
      expect(table.querySelectorAll('th')).toHaveLength(2);
      expect(table.querySelector('td:last-child code')?.textContent).toBe('packages/ui/src/tokens.css');
    }
  });
});
