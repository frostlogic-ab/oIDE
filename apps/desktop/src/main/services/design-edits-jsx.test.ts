import { describe, expect, it } from 'vitest';
import { tailwindColourHex, type DesignEdit } from '@oide/protocol';
import { compileDesign, jsxElementPositions } from '../../artifact-runtime/compile.js';
import { applyDesignEditsToFiles, designSourceInfo } from './design-edits.js';
import { applyJsxEdits, jsxSourceInfo } from './design-edits-jsx.js';
import { DASHBOARD_TSX, INLINE_JSX, PRICING_JSX, REACT_FIXTURES } from './design-edits-jsx.fixtures.js';

type Fixture = keyof typeof REACT_FIXTURES;

/**
 * The preview's reference for the element written at `needle` (its `<`), as the runtime makes it:
 * the test fails when the runtime would not map that element.
 */
function ref(file: Fixture, needle: string, nth = 0): string {
  const text = REACT_FIXTURES[file];
  let at = -1;
  for (let i = 0; i <= nth; i++) at = text.indexOf(needle, at + 1);
  if (at === -1) throw new Error(`no ${needle} in ${file}`);
  const line = text.slice(0, at).split('\n').length;
  const column = at - text.lastIndexOf('\n', at - 1);
  if (!jsxElementPositions(text).some((p) => p.line === line && p.column === column)) throw new Error(`${needle} is not an element start`);
  return `${file}:${line}:${column}`;
}

/** Apply edits to the fixtures; every edited file must still compile for the preview runtime. */
function apply(edits: DesignEdit[]) {
  const r = applyDesignEditsToFiles(edits, (p) => (REACT_FIXTURES as Record<string, string>)[p]);
  for (const [file, text] of r.files) {
    expect(() => compileDesign(text), file).not.toThrow();
    expect(() => compileDesign(text, { sourceMap: true }), file).not.toThrow();
  }
  return r;
}
const out = (r: ReturnType<typeof apply>, file: Fixture) => r.files.get(file) ?? REACT_FIXTURES[file];
const style = (src: string, prop: Extract<DesignEdit, { kind: 'style' }>['prop'], value: string): Extract<DesignEdit, { kind: 'style' }> => ({ kind: 'style', src, prop, value });

describe('React designs: Tailwind classes', () => {
  it('swaps text-xl for text-3xl', () => {
    const r = apply([style(ref('App.jsx', '<span className="text-xl'), 'font-size', '30px')]);
    expect(r.refused).toEqual([]);
    expect(out(r, 'App.jsx')).toContain('<span className="text-3xl font-bold tracking-tight">Acme</span>');
  });

  it('leaves md:text-xl alone and replaces only the unprefixed size', () => {
    const r = apply([style(ref('App.jsx', '<p className="mt-4'), 'font-size', '30px')]);
    expect(out(r, 'App.jsx')).toContain('<p className="mt-4 text-3xl md:text-xl text-slate-400 max-w-2xl mx-auto">');
  });

  it('adds pt-8 beside p-4 for a padding-top edit', () => {
    const r = apply([style(ref('App.jsx', '<div className="p-4'), 'padding-top', '32px')]);
    expect(out(r, 'App.jsx')).toContain('<div className="p-4 mt-8 inline-flex items-center gap-2 rounded-full bg-slate-900 text-sm pt-8">');
  });

  it("changes a button's bg-* class to the palette colour picked", () => {
    const r = apply([style(ref('App.jsx', '<button className="px-4'), 'background-color', tailwindColourHex('indigo-600')!)]);
    expect(out(r, 'App.jsx')).toContain('<button className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-slate-700 text-sm font-medium"');
  });

  it('writes a colour off the palette as an arbitrary value', () => {
    const r = apply([style(ref('App.jsx', '<button className="px-4'), 'background-color', '#123456')]);
    expect(out(r, 'App.jsx')).toContain('rounded-lg bg-[#123456] hover:bg-slate-700');
  });

  it('edits an element made in a loop once, in its JSX', () => {
    const r = apply([style(ref('App.jsx', '<button className="mt-8'), 'border-radius', '8px')]);
    expect(out(r, 'App.jsx')).toContain('<button className="mt-8 w-full py-3 rounded-lg bg-white text-slate-900 font-semibold">Get started</button>');
  });

  it('keeps properties without a utility as a style beside the classes', () => {
    const r = apply([style(ref('App.jsx', '<span className="text-xl'), 'font-family', "'Inter', sans-serif"), style(ref('App.jsx', '<span className="text-xl'), 'font-weight', '600')]);
    expect(out(r, 'App.jsx')).toContain(`<span style={{ fontFamily: "'Inter', sans-serif" }} className="text-xl font-semibold tracking-tight">Acme</span>`);
  });

  it('writes the class and drops an inline declaration that would override it', () => {
    const r = apply([style(ref('Dashboard.tsx', '<main'), 'color', tailwindColourHex('slate-900')!)]);
    expect(out(r, 'Dashboard.tsx')).toContain(`<main className="min-h-screen bg-slate-50 p-8 text-slate-900" style={{ fontFamily: 'Inter, sans-serif' }}>`);
  });

  it('adds and removes classes (the class chips)', () => {
    const src = ref('App.jsx', '<h3');
    const r = apply([
      { kind: 'class', src, prop: 'remove', value: 'font-semibold' },
      { kind: 'class', src, prop: 'add', value: 'md:text-2xl' },
    ]);
    expect(out(r, 'App.jsx')).toContain('<h3 className="text-xl md:text-2xl">{plan.name}</h3>');
  });
});

describe('React designs: computed classNames and style objects', () => {
  it('falls back to style for className={cx(...)}', () => {
    const r = apply([style(ref('Dashboard.tsx', '<span className={cx'), 'color', '#123456')]);
    expect(r.refused).toEqual([]);
    expect(out(r, 'Dashboard.tsx')).toContain(`<span style={{ color: '#123456' }} className={cx('mt-2 inline-flex text-xs font-medium'`);
  });

  it('refuses a class edit on a computed className (Ask the agent)', () => {
    const src = ref('Dashboard.tsx', '<span className={cx');
    const r = apply([{ kind: 'class', src, prop: 'add', value: 'underline' }]);
    expect(r.refused).toEqual([{ index: 0, reason: 'expression' }]);
    expect(r.files.size).toBe(0);
  });

  it('falls back to style for a template-literal className with an expression', () => {
    const r = apply([style(ref('App.jsx', '<div key={plan.name}'), 'padding', '40px')]);
    expect(out(r, 'App.jsx')).toContain(`<div style={{ padding: '40px' }} key={plan.name}`);
  });

  it('merges into a multi-line style object, keeping its layout', () => {
    const r = apply([style(ref('Inline.jsx', '<h1'), 'font-size', '40px'), style(ref('Inline.jsx', '<h1'), 'letter-spacing', '-0.5px')]);
    expect(out(r, 'Inline.jsx')).toContain(`        style={{
          fontSize: '40px',
          color: 'white',
          letterSpacing: '-0.5px',
        }}`);
  });

  it('removes a declaration from a style object, and spreads a style expression', () => {
    const r = apply([style(ref('Inline.jsx', '<div style={{'), 'gap', ''), style(ref('Inline.jsx', '<div style={styles'), 'border-radius', '4px')]);
    expect(out(r, 'Inline.jsx')).toContain(`<div style={{ display: 'flex', flexDirection: 'column', padding: 32, background: '#0f172a' }}>`);
    expect(out(r, 'Inline.jsx')).toContain(`<div style={{ ...styles.card, borderRadius: '4px' }}>`);
  });

  it('adds a style in a design that writes no Tailwind classes', () => {
    const r = apply([style(ref('Inline.jsx', '<button'), 'background-color', tailwindColourHex('indigo-600')!)]);
    expect(out(r, 'Inline.jsx')).toContain(`<button style={{ backgroundColor: '${tailwindColourHex('indigo-600')}' }}>Continue</button>`);
  });
});

describe('React designs: text', () => {
  it('replaces a literal text child, keeping the whitespace around it', () => {
    const r = apply([{ kind: 'text', src: ref('App.jsx', '<button className="px-4'), prop: 'text', value: 'Log in' }]);
    expect(out(r, 'App.jsx')).toMatch(/font-medium" onClick=\{\(\) => setAnnual\(!annual\)\}>\n {10}Log in\n {8}<\/button>/);
  });

  it('refuses an expression child with the Ask the agent reason', () => {
    const r = apply([{ kind: 'text', src: ref('App.jsx', '<p className="mt-4'), prop: 'text', value: 'New subtitle' }]);
    expect(r.refused).toEqual([{ index: 0, reason: 'expression' }]);
  });

  it('refuses text of an element with child elements', () => {
    const r = apply([{ kind: 'text', src: ref('App.jsx', '<div className="p-4'), prop: 'text', value: 'x' }]);
    expect(r.refused).toEqual([{ index: 0, reason: 'has_children' }]);
  });

  it('keeps a string-literal child a string, and writes text JSX would misread as an expression', () => {
    const r = apply([
      { kind: 'text', src: ref('Dashboard.tsx', '<h2'), prop: 'text', value: 'Revenue "today"' },
      { kind: 'text', src: ref('Inline.jsx', '<p>'), prop: 'text', value: 'Costs {a} & <b>' },
    ]);
    expect(out(r, 'Dashboard.tsx')).toContain('<h2 className="text-base font-semibold">{"Revenue \\"today\\""}</h2>');
    expect(out(r, 'Inline.jsx')).toContain('<p>{"Costs {a} & <b>"}</p>');
  });
});

describe('React designs: references', () => {
  it('refuses a reference that no longer lands on an element', () => {
    const r = apply([style('App.jsx:1:1', 'color', '#123456'), style('App.jsx:999:1', 'color', '#123456')]);
    expect(r.refused).toEqual([
      { index: 0, reason: 'moved' },
      { index: 1, reason: 'moved' },
    ]);
  });

  it('applies edits of several elements and files in one call, compiling each', () => {
    const r = apply([
      style(ref('App.jsx', '<span className="text-xl'), 'font-size', '30px'),
      { kind: 'text', src: ref('App.jsx', '<button className="mt-8'), prop: 'text', value: 'Choose plan' },
      style(ref('Dashboard.tsx', '<h1'), 'font-weight', '800'),
      style(ref('Inline.jsx', '<h1'), 'color', '#fff'),
    ]);
    expect(r.applied).toEqual([0, 1, 2, 3]);
    expect(out(r, 'App.jsx')).toContain('>Choose plan</button>');
    expect(out(r, 'Dashboard.tsx')).toContain('<h1 className="text-xl font-extrabold">');
    expect(out(r, 'Inline.jsx')).toContain(`color: '#fff',`);
  });

  it('applies every kind of edit to every element of the fixtures and still compiles', () => {
    for (const [file, text] of Object.entries(REACT_FIXTURES) as Array<[Fixture, string]>) {
      for (const p of jsxElementPositions(text)) {
        const src = `${file}:${p.line}:${p.column}`;
        const edits: DesignEdit[] = [
          style(src, 'font-size', '33px'),
          style(src, 'color', '#4F39F6'),
          style(src, 'padding-top', '32px'),
          style(src, 'font-family', 'Georgia, serif'),
          { kind: 'class', src, prop: 'add', value: 'md:p-4' },
          { kind: 'text', src, prop: 'text', value: 'New text' },
        ];
        apply(edits);
      }
    }
  });
});

describe('jsxSourceInfo', () => {
  const info = (text: string, needle: string) => jsxSourceInfo(text, text.indexOf(needle));
  it('reads the classes of a className string and the kind of text', () => {
    expect(info(PRICING_JSX, '<h3')).toEqual({ found: true, classes: ['text-xl', 'font-semibold'], classCode: false, text: 'expression' });
    expect(info(PRICING_JSX, '<button className="mt-8')).toMatchObject({ classes: ['mt-8', 'w-full', 'py-3', 'rounded-xl', 'bg-white', 'text-slate-900', 'font-semibold'], text: 'literal' });
    expect(info(PRICING_JSX, '<ul')).toMatchObject({ text: 'expression' });
    expect(info(PRICING_JSX, '<p className="mt-2')).toMatchObject({ text: 'children' });
  });

  it('tells a computed className, and no className in a Tailwind design or not', () => {
    expect(info(DASHBOARD_TSX, '<span className={cx')).toMatchObject({ classes: null, classCode: true });
    expect(info(DASHBOARD_TSX, '<div style={{ height')).toMatchObject({ classes: [], classCode: false });
    expect(info(INLINE_JSX, '<button')).toMatchObject({ classes: null, classCode: false, text: 'literal' });
    expect(jsxSourceInfo(INLINE_JSX, 0)).toMatchObject({ found: false });
  });

  it('is what artifacts.designSource answers for a reference', async () => {
    const store = { readFile: async (_id: string, path: string) => ({ path, encoding: 'utf8' as const, data: (REACT_FIXTURES as Record<string, string>)[path]!, size: 0, mime: 'text/plain' }) };
    await expect(designSourceInfo(store as never, { id: 'a', src: ref('App.jsx', '<h3') })).resolves.toMatchObject({ found: true, classes: ['text-xl', 'font-semibold'] });
    await expect(designSourceInfo(store as never, { id: 'a', src: 'index.html:10' })).resolves.toMatchObject({ found: false });
  });
});

describe('applyJsxEdits', () => {
  it('refuses everything when the source does not parse', () => {
    const r = applyJsxEdits('export default () => <div className="p-4">', [{ index: 0, offset: 21, edit: style('App.jsx:1:22', 'color', '#000') }]);
    expect(r.refused).toEqual([{ index: 0, reason: 'moved' }]);
  });
});

describe('React designs: Layers (structure)', () => {
  const inline = (needle: string, nth = 0) => ref('Inline.jsx', needle, nth);

  it('deletes an element with its line', () => {
    const r = apply([{ kind: 'delete', src: inline('<button>') }]);
    expect(r.applied).toEqual([0]);
    expect(out(r, 'Inline.jsx')).toContain('      </div>\n    </div>\n  );');
    expect(out(r, 'Inline.jsx')).not.toContain('Continue');
  });

  it('duplicates an element after itself, and edits its copy by the `+newId` reference', () => {
    const h1 = inline('<h1');
    const r = apply([
      { kind: 'duplicate', src: h1, newId: 'n1' },
      style(`${h1}+n1`, 'color', '#f00'),
    ]);
    expect(r.applied).toEqual([0, 1]);
    const text = out(r, 'Inline.jsx');
    expect(text.match(/<h1/g)).toHaveLength(2);
    // The copy is on its own line, indented like the original, and only it got the colour.
    expect(text).toContain("      >\n        Hello\n      </h1>\n      <h1\n        style={{\n          fontSize: 32,\n          color: '#f00',");
    expect(text).toContain("color: 'white'");
  });

  it('moves an element before another and into one, as the last child', () => {
    const before = apply([{ kind: 'move', src: inline('<button>'), beforeSrc: inline('<h1') }]);
    expect(out(before, 'Inline.jsx')).toContain("background: '#0f172a' }}>\n      <button>Continue</button>\n      <h1\n");
    const into = apply([{ kind: 'move', src: inline('<button>'), intoSrc: inline('<div style={styles.card}') }]);
    expect(out(into, 'Inline.jsx')).toContain('<div style={styles.card}>\n        <p>Plain text card</p>\n        <button>Continue</button>\n      </div>\n    </div>');
  });

  it('groups siblings in a flex column div, re-indented, and names the group by its new reference', () => {
    const r = apply([
      { kind: 'wrap', srcs: [inline('<div style={styles.card}'), inline('<button>')], newId: 'n1' },
      { kind: 'rename', src: 'Inline.jsx:n1', value: 'Actions' },
    ]);
    expect(r.applied).toEqual([0, 1]);
    expect(out(r, 'Inline.jsx')).toContain(
      `      <div data-name="Actions" style={{ display: 'flex', flexDirection: 'column' }}>\n        <div style={styles.card}>\n          <p>Plain text card</p>\n        </div>\n        <button>Continue</button>\n      </div>\n    </div>`,
    );
  });

  it('ungroups an element: its children move out a level', () => {
    const r = apply([{ kind: 'unwrap', src: inline('<div style={styles.card}') }]);
    expect(r.applied).toEqual([0]);
    expect(out(r, 'Inline.jsx')).toContain('      </h1>\n      <p>Plain text card</p>\n      <button>Continue</button>');
  });

  it('renames with data-name, and removes it with an empty name', () => {
    const h1 = ref('App.jsx', '<h1');
    const named = apply([{ kind: 'rename', src: h1, value: 'Hero  title' }]);
    expect(out(named, 'App.jsx')).toContain('<h1 data-name="Hero title" className="text-4xl');
    const twice = applyDesignEditsToFiles(
      [
        { kind: 'rename', src: 'X.jsx:1:22', value: '' },
        { kind: 'rename', src: 'X.jsx:2:17', value: 'Card' },
      ],
      () => 'export default () => <p data-name="A">x</p>;\nconst B = () => <p data-name={n}>y</p>;',
    );
    expect(twice.files.get('X.jsx')).toBe('export default () => <p>x</p>;\nconst B = () => <p data-name={n}>y</p>;');
    expect(twice.refused).toEqual([{ index: 1, reason: 'expression' }]);
  });

  it('refuses elements made in code, a component root, a component child and a list target (Ask the agent)', () => {
    const r = apply([
      { kind: 'delete', src: ref('App.jsx', '<div key={plan.name}') }, // in .map
      { kind: 'duplicate', src: ref('App.jsx', '<div className="min-h-screen'), newId: 'n1' }, // the component's root
      { kind: 'delete', src: ref('Dashboard.tsx', '<XAxis') }, // a child of a component
      { kind: 'move', src: ref('App.jsx', '<h1'), intoSrc: ref('App.jsx', '<div className="grid') }, // children made by a .map
      { kind: 'move', src: ref('App.jsx', '<h1'), beforeSrc: ref('App.jsx', '<li') }, // before an element in a .map
      { kind: 'unwrap', src: ref('Dashboard.tsx', '<ResponsiveContainer') }, // a component: not a host element
      { kind: 'wrap', srcs: [ref('App.jsx', '<h1'), ref('App.jsx', '<span className="text-xl')], newId: 'n2' }, // different parents
      { kind: 'move', src: ref('App.jsx', '<section'), intoSrc: ref('App.jsx', '<h1') }, // into itself
      { kind: 'image', src: ref('App.jsx', '<h1'), value: 'assets/a.png' },
      { kind: 'wrap', srcs: [ref('App.jsx', '<h1'), 'index.html:10'], newId: 'n3' }, // two files
    ]);
    expect(r.refused).toEqual([
      { index: 0, reason: 'expression' },
      { index: 1, reason: 'expression' },
      { index: 2, reason: 'expression' },
      { index: 3, reason: 'expression' },
      { index: 4, reason: 'expression' },
      { index: 5, reason: 'unsupported' },
      { index: 6, reason: 'unsupported' },
      { index: 7, reason: 'unsupported' },
      { index: 8, reason: 'unsupported' },
      { index: 9, reason: 'unsupported' },
    ]);
    expect(r.files.size).toBe(0);
  });

  it('refuses a move out of its own JSX tree: into another component, or out of a .map callback', () => {
    const text = [
      'function Card({ title }) {',
      '  return (<div className="card"><h2>{title}</h2></div>);',
      '}',
      'export default function App({ items }) {',
      '  return (',
      '    <main>',
      '      <section>Intro</section>',
      '      <Card title="Hi" />',
      '      <ul>{items.map((item) => <li key={item.id}><span>{item.name}</span></li>)}</ul>',
      '    </main>',
      '  );',
      '}',
      '',
    ].join('\n');
    const at = (needle: string) => {
      const o = text.indexOf(needle);
      return `X.jsx:${text.slice(0, o).split('\n').length}:${o - text.lastIndexOf('\n', o - 1)}`;
    };
    const r = applyDesignEditsToFiles(
      [
        { kind: 'move', src: at('<h2'), beforeSrc: at('<section') }, // Card's h2 into App: `title` is Card's
        { kind: 'move', src: at('<section'), intoSrc: at('<div className="card"') }, // App's section into Card
        { kind: 'move', src: at('<span'), beforeSrc: at('<section') }, // out of the .map callback: `item`
        { kind: 'move', src: at('<section'), beforeSrc: at('<ul') }, // within App's own tree: fine
      ],
      (p) => (p === 'X.jsx' ? text : undefined),
    );
    expect(r.refused).toEqual([
      { index: 0, reason: 'expression' },
      { index: 1, reason: 'expression' },
      { index: 2, reason: 'expression' },
    ]);
    expect(r.applied).toEqual([3]);
    expect(r.files.get('X.jsx')).toContain(['    <main>', '      <Card title="Hi" />', '      <section>Intro</section>', '      <ul>'].join('\n'));
  });

  it('follows references through earlier edits and refuses one an earlier edit deleted', () => {
    const r = apply([
      { kind: 'delete', src: inline('<h1') },
      style(inline('<button>'), 'color', '#fff'),
      { kind: 'text', src: inline('<p>'), prop: 'text', value: 'Moved on' },
      { kind: 'delete', src: inline('<h1') },
    ]);
    expect(r.applied).toEqual([0, 1, 2]);
    expect(r.refused).toEqual([{ index: 3, reason: 'moved' }]);
    expect(out(r, 'Inline.jsx')).toContain("<p>Moved on</p>\n      </div>\n      <button style={{ color: '#fff' }}>Continue</button>");
  });

  it('duplicates, deletes and ungroups every element of the fixtures and still compiles', () => {
    for (const [file, text] of Object.entries(REACT_FIXTURES) as Array<[Fixture, string]>) {
      for (const p of jsxElementPositions(text)) {
        const src = `${file}:${p.line}:${p.column}`;
        apply([{ kind: 'duplicate', src, newId: 'n1' }]);
        apply([{ kind: 'delete', src }]);
        apply([{ kind: 'unwrap', src }]);
      }
    }
  });
});
