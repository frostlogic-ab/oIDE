import * as React from 'react';
import * as JsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { asCommonJs, compileDesign, jsxElementPositions, makeJsxDevRuntime, makeRequire, pickComponent, UnsupportedImportError, withSourceCreateElement, wrapForScript } from './compile.js';

/** Runs compiled code the way the runtime's inline <script> does (tests only use Function). */
function run(code: string, modules: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const module: { exports: Record<string, unknown> } = { exports: {} };
  new Function('require', 'module', 'exports', code)(makeRequire(modules), module, module.exports);
  return module.exports;
}

const Camera = (props: { size?: number }) => React.createElement('svg', { 'data-icon': 'camera', width: props.size ?? 24 });
const MODULES = {
  react: asCommonJs(React as unknown as Record<string, unknown>),
  'react/jsx-runtime': asCommonJs(JsxRuntime as unknown as Record<string, unknown>),
  'lucide-react': asCommonJs({ Camera }),
};

const CLAUDE_STYLE = `import React, { useState } from 'react';
import { Camera } from 'lucide-react';

type Props = { start?: number };

export default function Counter({ start = 2 }: Props) {
  const [n, setN] = useState<number>(start);
  return (
    <div className="p-4 bg-slate-900 text-white">
      <Camera size={16} />
      <h1 className="text-xl">Count {n}</h1>
      <button onClick={() => setN(n + 1)}>Add</button>
    </div>
  );
}
`;

describe('React design runtime: compile', () => {
  it('compiles a claude.ai-style component (TS, hooks, lucide icon, Tailwind classes) and renders it', () => {
    const exports = run(compileDesign(CLAUDE_STYLE), MODULES);
    const C = pickComponent(exports) as React.ComponentType;
    const html = renderToStaticMarkup(React.createElement(C));
    expect(html).toContain('Count 2');
    expect(html).toContain('class="p-4 bg-slate-900 text-white"');
    expect(html).toContain('data-icon="camera"');
  });

  it('works without importing React (automatic JSX runtime)', () => {
    const exports = run(compileDesign(`export default () => <p>Hi</p>;`), MODULES);
    expect(renderToStaticMarkup(React.createElement(pickComponent(exports) as React.ComponentType))).toBe('<p>Hi</p>');
  });

  it('refuses modules the runtime does not bundle, by name', () => {
    const code = compileDesign(`import { Button } from '@/components/ui/button';\nexport default () => <Button />;`);
    expect(() => run(code, MODULES)).toThrow(UnsupportedImportError);
    expect(() => run(code, MODULES)).toThrow(/@\/components\/ui\/button/);
    expect(() => makeRequire(MODULES)('__proto__')).toThrow(UnsupportedImportError);
    expect(() => makeRequire(MODULES)('constructor')).toThrow(UnsupportedImportError);
  });

  it('throws on a syntax error instead of running anything', () => {
    expect(() => compileDesign('export default function () { return <div> }')).toThrow();
  });

  it('picks the default export, else the only exported function', () => {
    const f = () => null;
    expect(pickComponent({ default: f })).toBe(f);
    expect(pickComponent({ __esModule: true, App: f })).toBe(f);
    expect(pickComponent({ A: f, B: () => null })).toBeUndefined();
    expect(pickComponent({})).toBeUndefined();
  });

  it('wraps code for an inline script that calls the define hook', () => {
    const s = wrapForScript('exports.x = 1;', '__oideDefine');
    expect(s.startsWith('window["__oideDefine"](function (require, module, exports) {')).toBe(true);
    expect(s).toContain('exports.x = 1;');
  });
});

describe('React design runtime: source map (ADR 0046)', () => {
  const APP = `import { Camera } from 'lucide-react';

function Card({ title }) {
  return <section className="card"><h2>{title}</h2></section>;
}

export default function App() {
  const items = ['a', 'b', 'c'];
  return (
    <main id="top">
      <Card title="One" />
      <ul>{items.map((i) => <li key={i}>{i}</li>)}</ul>
      <Camera size={16} />
      <>
        <p title={<b>x</b> ? 'y' : 'n'}>Hi</p>
      </>
    </main>
  );
}
`;
  const render = (code: string, file = 'App.jsx') => {
    const exports = run(code, {
      ...MODULES,
      react: asCommonJs(withSourceCreateElement(React as unknown as Record<string, unknown>, file)),
      'react/jsx-dev-runtime': asCommonJs(makeJsxDevRuntime(JsxRuntime, file)),
    });
    return renderToStaticMarkup(React.createElement(pickComponent(exports) as React.ComponentType));
  };
  /** The 1-based line and column of the `n`th (0-based) occurrence of `needle` in APP. */
  const at = (needle: string, n = 0) => {
    let i = -1;
    for (let k = 0; k <= n; k++) i = APP.indexOf(needle, i + 1);
    const before = APP.slice(0, i).split('\n');
    return `${before.length}:${before.at(-1)!.length + 1}`;
  };

  it('gives host elements App.jsx:<line>:<column> of their JSX tag, and components none', () => {
    const html = render(compileDesign(APP, { sourceMap: true }));
    expect(html).toContain(`<main id="top" data-oide-src="App.jsx:${at('<main')}">`);
    expect(html).toContain(`<section class="card" data-oide-src="App.jsx:${at('<section')}"><h2 data-oide-src="App.jsx:${at('<h2')}">One</h2></section>`);
    expect(html).toContain(`<ul data-oide-src="App.jsx:${at('<ul')}">`);
    expect(html).toContain(`<p title="y" data-oide-src="App.jsx:${at('<p ')}">Hi</p>`);
    // Elements made in a loop share one source.
    expect(html.match(new RegExp(`<li data-oide-src="App.jsx:${at('<li')}">`, 'g'))).toHaveLength(3);
    // A component (<Card>, the lucide <Camera>) gets none: what it renders carries its own, or none
    // when it is not written in the design (the icon library's svg).
    expect(html).toContain('<svg data-icon="camera" width="16"></svg>');
    expect(html.match(/data-oide-src=/g)).toHaveLength(8);
  });

  it('names the design entry it was given', () => {
    expect(render(compileDesign('export default () => <p>Hi</p>;', { sourceMap: true }), 'pages/Home.tsx')).toBe('<p data-oide-src="pages/Home.tsx:1:22">Hi</p>');
  });

  it('adds nothing without the map (thumbnails, captures) or through the production runtime', () => {
    expect(render(compileDesign(APP))).not.toContain('data-oide-src');
    expect(run(compileDesign(APP), MODULES)).toBeTruthy();
  });

  it('lists element positions in the order Sucrase writes their source objects', () => {
    expect(jsxElementPositions('const a = x < y;\nconst b = <div a={c / 2} b={<i />}>\n  <Foo />{[1].map((i) => <p key={i}>{i}</p>)}<>f</>\n</div>;')).toEqual([
      { line: 2, column: 29 }, // <i />, inside an attribute
      { line: 3, column: 3 }, // <Foo />
      { line: 3, column: 26 }, // <p>
      { line: 3, column: 46 }, // <>
      { line: 2, column: 11 }, // <div>, after everything inside it
    ]);
  });

  it('maps an element with a key after a prop spread (Sucrase compiles it to createElement) and what is inside it', () => {
    // One line: the <ul>'s source object comes before its children's, unlike jsxDEV.
    expect(render(compileDesign('export default (p) => <ul {...p} key="k"><li>a</li></ul>;', { sourceMap: true }))).toBe(
      '<ul data-oide-src="App.jsx:1:23"><li data-oide-src="App.jsx:1:42">a</li></ul>',
    );
    // An element in its attributes comes before it, its children after; across lines, and through
    // `React.createElement` reached by a default import.
    const src = [
      "import React from 'react';",
      'const Icon = ({ el }) => el;',
      'export default function App() {',
      '  const p = { className: "x" };',
      '  return (',
      '    <section {...p} key="s" title="t">',
      '      <Icon el={<i {...p} key="i" />} />',
      '      <span>{[1, 2].map((n) => <b {...p} key={n}>{n}</b>)}</span>',
      '    </section>',
      '  );',
      '}',
    ].join('\n');
    const lines = src.split('\n');
    /** `<line>:<column>` (1-based) of the first `needle` on 1-based line `n`. */
    const on = (n: number, needle: string) => `${n}:${lines[n - 1]!.indexOf(needle) + 1}`;
    const html = render(compileDesign(src, { sourceMap: true }));
    expect(html).toBe(
      `<section class="x" title="t" data-oide-src="App.jsx:${on(6, '<section')}"><i class="x" data-oide-src="App.jsx:${on(7, '<i')}"></i>` +
        `<span data-oide-src="App.jsx:${on(8, '<span')}"><b class="x" data-oide-src="App.jsx:${on(8, '<b')}">1</b><b class="x" data-oide-src="App.jsx:${on(8, '<b')}">2</b></span></section>`,
    );
    expect(jsxElementPositions('<a {...p} key="k" t={<i />}><b /></a>')).toEqual([
      { line: 1, column: 22 }, // <i />, in its attributes
      { line: 1, column: 1 }, // <a>, at the end of its start tag
      { line: 1, column: 29 }, // <b />, its child
    ]);
  });

  it('writes the column into each jsxDEV source object', () => {
    const code = compileDesign('export default () => <p>Hi</p>;', { sourceMap: true });
    expect(code).toMatch(/lineNumber: 1, columnNumber: 22\}/);
  });
});
