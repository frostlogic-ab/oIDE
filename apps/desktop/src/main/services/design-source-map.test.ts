import { describe, expect, it } from 'vitest';
import { locateSource, parseSourceRef, SOURCE_MAP_MAX_BYTES, withSourceMap } from './design-source-map.js';

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Café</title>
<style>p > b { color: red }</style></head>
<body class="x">
  <!-- <div>not an element</div> -->
  <header data-x='a > b'><h1>Hi ✨</h1></header>
  <IMG src="a.png" alt="">
  <svg viewBox="0 0 1 1"><foreignObject><p>in svg</p></foreignObject></svg>
  <template><li>later</li></template>
  <table><tr><td>cell</td></tr></table>
  <input disabled/>
</body>
</html>
`;

/** Every `data-oide-src` value in a served page, in order. */
const srcsOf = (html: string) => [...html.matchAll(/data-oide-src="([^"]*)"/g)].map((m) => m[1]!);

describe('design source map: HTML (ADR 0046)', () => {
  it('maps every start tag written in the file, and each offset resolves back to that tag', () => {
    const { html, state } = withSourceMap(PAGE, 'index.html');
    expect(state).toBe('on');
    const srcs = srcsOf(html);
    // html, head, meta, title, style, body, header, h1, img, svg, foreignObject, p, template, li, table, tr, td, input
    // (no tbody: the parser adds it, the file has none), and nothing inside the comment.
    expect(srcs).toHaveLength(18);
    const tags = srcs.map((s) => locateSource(PAGE, s));
    expect(tags.map((t) => t?.tag)).toEqual(['html', 'head', 'meta', 'title', 'style', 'body', 'header', 'h1', 'img', 'svg', 'foreignObject', 'p', 'template', 'li', 'table', 'tr', 'td', 'input']);
    for (const t of tags) {
      expect(t!.file).toBe('index.html');
      const text = PAGE.slice(t!.start, t!.end);
      expect(text.startsWith('<')).toBe(true);
      expect(text.endsWith('>')).toBe(true);
      expect(text.toLowerCase().startsWith(`<${t!.tag.toLowerCase()}`)).toBe(true);
    }
    expect(PAGE.slice(tags[6]!.start, tags[6]!.end)).toBe(`<header data-x='a > b'>`);
    expect(PAGE.slice(tags[17]!.start, tags[17]!.end)).toBe('<input disabled/>');
  });

  it('only adds attributes: removing them gives back the file exactly', () => {
    const { html } = withSourceMap(PAGE, 'pages/a "b".html');
    expect(html).toContain('data-oide-src="pages/a &quot;b&quot;.html:');
    expect(html.replace(/ data-oide-src="[^"]*"/g, '')).toBe(PAGE);
  });

  it('wins over a data-oide-src the page writes itself (the first of two equal attributes counts)', () => {
    const page = '<p data-oide-src="evil.html:1">x</p>';
    expect(withSourceMap(page, 'index.html').html).toBe('<p data-oide-src="index.html:0" data-oide-src="evil.html:1">x</p>');
  });

  it('keeps offsets right with CRLF line ends, a byte-order mark and characters outside the BMP', () => {
    const page = '﻿<div>\r\n  <span>😀</span>\r\n  <b>x</b>\r\n</div>';
    const srcs = srcsOf(withSourceMap(page, 'index.html').html);
    expect(srcs.map((s) => locateSource(page, s)?.tag)).toEqual(['div', 'span', 'b']);
    expect(srcs.map((s) => page.slice(locateSource(page, s)!.start, locateSource(page, s)!.end))).toEqual(['<div>', '<span>', '<b>']);
  });

  it('serves a page over the size bound without the map', () => {
    const big = `<p>${'x'.repeat(SOURCE_MAP_MAX_BYTES)}</p>`;
    const r = withSourceMap(big, 'index.html');
    expect(r.state).toBe('too-large');
    expect(r.html).toBe(big);
  });

  it('does not resolve an offset that is not a start tag of this text (the file changed)', () => {
    expect(locateSource(PAGE, 'index.html:1')).toBeUndefined();
    expect(locateSource(PAGE, `index.html:${PAGE.indexOf('<div>not')}`)).toBeUndefined(); // inside a comment
    expect(locateSource(PAGE, `index.html:${PAGE.indexOf('</h1>')}`)).toBeUndefined(); // an end tag
    expect(locateSource(PAGE, 'index.html:999999')).toBeUndefined();
    expect(locateSource(PAGE, 'nonsense')).toBeUndefined();
  });
});

describe('design source map: React references', () => {
  const APP = `export default function App() {
  const items = [1, 2];
  return (
    <main className="p-4" onClick={() => items.length > 1}>
      <Card title="a > b" />
      {items.map((i) => <li key={i}>{i}</li>)}
      <img src="x.png"
        alt={\`a \${1 > 0}\`} />
    </main>
  );
}
`;
  it('resolves <file>:<line>:<column> to the JSX start tag', () => {
    expect(locateSource(APP, 'App.jsx:4:5')).toMatchObject({ file: 'App.jsx', tag: 'main' });
    const main = locateSource(APP, 'App.jsx:4:5')!;
    expect(APP.slice(main.start, main.end)).toBe('<main className="p-4" onClick={() => items.length > 1}>');
    const li = locateSource(APP, 'App.jsx:6:25')!;
    expect(APP.slice(li.start, li.end)).toBe('<li key={i}>');
    const img = locateSource(APP, 'App.jsx:7:7')!;
    expect(APP.slice(img.start, img.end)).toBe('<img src="x.png"\n        alt={`a ${1 > 0}`} />');
    expect(locateSource(APP, 'App.jsx:4:6')).toBeUndefined();
    expect(locateSource(APP, 'App.jsx:99:1')).toBeUndefined();
    expect(locateSource(APP, 'App.jsx:1:999')).toBeUndefined();
  });

  it('finds the end of a start tag with quotes in comments, regular expressions and nested elements in its attributes', () => {
    const tag = [`<div // don't wrap`, `    className="a" /* it's */ title={/* it's */ x}`, `    ok={/}>/.test(s)} icon={<i a=">" />}>`];
    const text = ['export default () => (', `  ${tag[0]}`, tag[1], tag[2], "    don't", '  </div>', ');'].join('\n');
    const div = locateSource(text, 'App.jsx:2:3')!;
    expect(text.slice(div.start, div.end)).toBe(tag.join('\n'));
    const i = locateSource(text, 'App.jsx:4:29')!;
    expect(text.slice(i.start, i.end)).toBe('<i a=">" />');
    // Not JSX that parses: nothing rather than a guess.
    expect(locateSource('const a = <div title="x>', 'App.jsx:1:11')).toBeUndefined();
  });

  it('parses both reference forms, by the file: a React file never takes an offset, a page never a line and column', () => {
    expect(parseSourceRef('App.jsx:12')).toBeUndefined();
    // A lines-only reference is no offset, even where the text has a `<` (here at 8).
    expect(locateSource('<div>\n  <p>x</p>\n</div>', 'App.jsx:8')).toBeUndefined();
    expect(parseSourceRef('src/Board.TSX:3:7')).toEqual({ file: 'src/Board.TSX', line: 3, column: 7 });
    expect(parseSourceRef('index.html:3:7')).toEqual({ file: 'index.html:3', offset: 7 });
    expect(parseSourceRef('pages/a:b.html:12')).toEqual({ file: 'pages/a:b.html', offset: 12 });
    expect(parseSourceRef('App.tsx:3:7')).toEqual({ file: 'App.tsx', line: 3, column: 7 });
    expect(parseSourceRef('App.tsx:0:7')).toBeUndefined();
    expect(parseSourceRef('index.html')).toBeUndefined();
  });
});
