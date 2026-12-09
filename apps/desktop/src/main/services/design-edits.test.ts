import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Commands, type DesignEdit } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { applyDesignEditsToFiles, GROUP_OPEN_TAG, mergeStyle, runDesignEdits } from './design-edits.js';
import { withSourceMap } from './design-source-map.js';

const PAGE = `<!doctype html>
<html>
<body>
  <main>
    <h1 class="title" style="font-size: 20px; margin: 0 0 8px; color: #333">Hello <b>there</b></h1>
    <h2 id="sub">A subtitle</h2>
    <img src="a.png" alt="">
  </main>
</body>
</html>
`;

/** The `data-oide-src` of the first served element with this tag (what the frame would report). */
function srcOf(html: string, tag: string, path = 'index.html'): string {
  const served = withSourceMap(html, path).html;
  const m = new RegExp(`<${tag} data-oide-src="([^"]+)"`).exec(served);
  if (!m) throw new Error(`no ${tag}`);
  return m[1]!;
}

const apply = (edits: DesignEdit[], files: Record<string, string> = { 'index.html': PAGE }) => applyDesignEditsToFiles(edits, (p) => files[p]);

describe('applyDesignEditsToFiles', () => {
  it('merges a font-size and colour edit into an existing style attribute without touching other declarations', () => {
    const src = srcOf(PAGE, 'h1');
    const r = apply([
      { kind: 'style', src, prop: 'font-size', value: '32px' },
      { kind: 'style', src, prop: 'color', value: '#1E2430' },
    ]);
    expect(r.refused).toEqual([]);
    expect(r.applied).toEqual([0, 1]);
    const out = r.files.get('index.html')!;
    expect(out).toContain('<h1 class="title" style="font-size: 32px; margin: 0 0 8px; color: #1E2430;">Hello <b>there</b></h1>');
    // Nothing else in the file moved.
    expect(out.replace('font-size: 32px; margin: 0 0 8px; color: #1E2430;', 'font-size: 20px; margin: 0 0 8px; color: #333')).toBe(PAGE);
  });

  it('adds a style attribute where there is none, and removes a declaration on an empty value', () => {
    const r = apply([
      { kind: 'style', src: srcOf(PAGE, 'h2'), prop: 'gap', value: '24px' },
      { kind: 'style', src: srcOf(PAGE, 'h1'), prop: 'margin', value: '' },
    ]);
    const out = r.files.get('index.html')!;
    expect(out).toContain('<h2 style="gap: 24px;" id="sub">A subtitle</h2>');
    expect(out).toContain('<h1 class="title" style="font-size: 20px; color: #333;">');
  });

  it('writes CSS strings with single quotes so the attribute stays readable', () => {
    const out = apply([{ kind: 'style', src: srcOf(PAGE, 'h2'), prop: 'font-family', value: '"Inter", sans-serif' }]).files.get('index.html')!;
    expect(out).toContain(`<h2 style="font-family: 'Inter', sans-serif;" id="sub">`);
  });

  it("replaces only that element's text", () => {
    const r = apply([{ kind: 'text', src: srcOf(PAGE, 'h2'), prop: 'text', value: 'Fish & <chips>' }]);
    expect(r.refused).toEqual([]);
    expect(r.files.get('index.html')).toBe(PAGE.replace('<h2 id="sub">A subtitle</h2>', '<h2 id="sub">Fish &amp; &lt;chips&gt;</h2>'));
  });

  it('refuses text for an element with child elements, and an element that moved', () => {
    const h1 = srcOf(PAGE, 'h1');
    const r = apply([
      { kind: 'text', src: h1, prop: 'text', value: 'x' },
      { kind: 'style', src: 'index.html:3', prop: 'color', value: 'red' },
      { kind: 'style', src: 'App.jsx:3:5', prop: 'color', value: 'red' },
      { kind: 'style', src: 'other.html:0', prop: 'color', value: 'red' },
    ]);
    expect(r.refused).toEqual([
      { index: 0, reason: 'has_children' },
      { index: 1, reason: 'moved' },
      { index: 2, reason: 'missing' }, // a React file (design-edits-jsx.test.ts) this page set does not have
      { index: 3, reason: 'missing' },
    ]);
    expect(r.files.size).toBe(0);
  });

  it('sets an allowed attribute', () => {
    const out = apply([{ kind: 'attr', src: srcOf(PAGE, 'img'), prop: 'alt', value: 'A "cat"' }]).files.get('index.html')!;
    expect(out).toContain('<img src="a.png" alt="A &quot;cat&quot;">');
  });

  it('keeps unknown fragments and the first of duplicate declarations', () => {
    expect(mergeStyle('color: red; /* x */; COLOR: blue; padding: 1px', new Map([['color', '#000']]))).toBe('color: #000; /* x */; padding: 1px;');
  });
});

const LAYERS = `<!doctype html>
<html>
<head><title>Landing</title></head>
<body>
  <header class="top">
    <h1>Brand</h1>
  </header>
  <section id="hero">
    <h2>Hero</h2>
    <p>Lead <b>text</b></p>
  </section>
  <section id="pricing">
    <h2>Pricing</h2>
  </section>
  <footer>Footer</footer>
</body>
</html>
`;

/** The reference the frame would give the first served element that starts with this text (`<section id="hero"`). */
function refOf(html: string, startsWith: string, path = 'index.html'): string {
  const at = html.indexOf(startsWith);
  if (at === -1) throw new Error(`no ${startsWith}`);
  return `${path}:${at}`;
}
const applyTo = (html: string, edits: DesignEdit[]) => applyDesignEditsToFiles(edits, (p) => (p === 'index.html' ? html : undefined));
const out = (html: string, edits: DesignEdit[]) => {
  const r = applyTo(html, edits);
  expect(r.refused).toEqual([]);
  return r.files.get('index.html')!;
};

describe('applyDesignEditsToFiles: structure (Layers panel)', () => {
  const hero = refOf(LAYERS, '<section id="hero"');
  const pricing = refOf(LAYERS, '<section id="pricing"');
  const footer = refOf(LAYERS, '<footer');
  const header = refOf(LAYERS, '<header');
  const heroBlock = '  <section id="hero">\n    <h2>Hero</h2>\n    <p>Lead <b>text</b></p>\n  </section>\n';
  const pricingBlock = '  <section id="pricing">\n    <h2>Pricing</h2>\n  </section>\n';

  it('srcOf agrees with the served map', () => {
    expect(srcOf(LAYERS, 'footer')).toBe(footer);
  });

  it('duplicates an element on a line of its own right after it', () => {
    expect(out(LAYERS, [{ kind: 'duplicate', src: pricing, newId: 'n1' }])).toBe(LAYERS.replace(pricingBlock, pricingBlock + pricingBlock));
  });

  it('deletes an element and its lines, leaving the rest byte-identical', () => {
    expect(out(LAYERS, [{ kind: 'delete', src: hero }])).toBe(LAYERS.replace(heroBlock, ''));
    // Inline: only the element goes.
    const p = refOf(LAYERS, '<b>');
    expect(out(LAYERS, [{ kind: 'delete', src: p }])).toBe(LAYERS.replace('<p>Lead <b>text</b></p>', '<p>Lead </p>'));
  });

  it('moves a section above another (Layers drag) and to the end of a container', () => {
    expect(out(LAYERS, [{ kind: 'move', src: pricing, beforeSrc: hero }])).toBe(LAYERS.replace(heroBlock + pricingBlock, pricingBlock + heroBlock));
    expect(out(LAYERS, [{ kind: 'move', src: header, intoSrc: pricing }])).toBe(
      LAYERS.replace('  <header class="top">\n    <h1>Brand</h1>\n  </header>\n', '').replace(
        '    <h2>Pricing</h2>\n  </section>',
        '    <h2>Pricing</h2>\n    <header class="top">\n    <h1>Brand</h1>\n  </header>\n  </section>',
      ),
    );
  });

  it('wraps siblings in a flex-column div (Group), indenting the lines inside', () => {
    expect(out(LAYERS, [{ kind: 'wrap', srcs: [pricing, hero], newId: 'n1' }])).toBe(
      LAYERS.replace(
        heroBlock + pricingBlock,
        `  ${GROUP_OPEN_TAG}\n    <section id="hero">\n      <h2>Hero</h2>\n      <p>Lead <b>text</b></p>\n    </section>\n    <section id="pricing">\n      <h2>Pricing</h2>\n    </section>\n  </div>\n`,
      ),
    );
  });

  it('unwraps an element (Ungroup), keeping its children one level out', () => {
    expect(out(LAYERS, [{ kind: 'unwrap', src: hero }])).toBe(LAYERS.replace(heroBlock, '  <h2>Hero</h2>\n  <p>Lead <b>text</b></p>\n'));
    // Group then Ungroup gives the file back.
    expect(out(LAYERS, [{ kind: 'wrap', srcs: [hero, pricing], newId: 'n2' }, { kind: 'unwrap', src: 'index.html:n2' }])).toBe(LAYERS);
  });

  it('renames (data-name) and removes the name again', () => {
    const named = out(LAYERS, [{ kind: 'rename', src: hero, value: 'Hero "A"' }]);
    expect(named).toBe(LAYERS.replace('<section id="hero">', '<section data-name="Hero &quot;A&quot;" id="hero">'));
    const heroNamed = refOf(named, '<section data-name');
    expect(out(named, [{ kind: 'rename', src: heroNamed, value: '' }])).toBe(LAYERS);
  });

  it('follows elements through earlier edits: a copy, a moved element and a new group', () => {
    const h2 = refOf(LAYERS, '<h2>Pricing');
    const r = out(LAYERS, [
      { kind: 'duplicate', src: pricing, newId: 'n1' },
      // The copy's heading, named by the frame's reference for it.
      { kind: 'text', src: `${h2}+n1`, prop: 'text', value: 'Plans' },
      { kind: 'move', src: `${pricing}+n1`, beforeSrc: hero },
      { kind: 'style', src: hero, prop: 'color', value: 'red' },
      { kind: 'wrap', srcs: [footer], newId: 'n2' },
      { kind: 'rename', src: 'index.html:n2', value: 'Bottom' },
    ]);
    expect(r).toBe(
      LAYERS.replace(heroBlock, '  <section id="pricing">\n    <h2>Plans</h2>\n  </section>\n' + heroBlock.replace('<section id="hero">', '<section style="color: red;" id="hero">')).replace(
        '  <footer>Footer</footer>\n',
        '  <div data-name="Bottom" style="display: flex; flex-direction: column;">\n    <footer>Footer</footer>\n  </div>\n',
      ),
    );
  });

  it('refuses a stale source, the page frame, a move into itself and an unknown new element', () => {
    const r = applyTo(LAYERS, [
      { kind: 'delete', src: `index.html:${LAYERS.indexOf('<section id="hero"') + 1}` },
      { kind: 'move', src: hero, beforeSrc: 'index.html:7' },
      { kind: 'delete', src: refOf(LAYERS, '<body') },
      { kind: 'move', src: hero, intoSrc: refOf(LAYERS, '<p>') },
      { kind: 'unwrap', src: 'index.html:n9' },
      { kind: 'duplicate', src: 'App.jsx:3:5', newId: 'n1' },
      { kind: 'move', src: hero, beforeSrc: 'other.html:0' },
    ]);
    expect(r.refused).toEqual([
      { index: 0, reason: 'moved' },
      { index: 1, reason: 'moved' },
      { index: 2, reason: 'unsupported' },
      { index: 3, reason: 'unsupported' },
      { index: 4, reason: 'moved' },
      { index: 5, reason: 'missing' }, // a React file (design-edits-jsx.test.ts) this page set does not have
      { index: 6, reason: 'unsupported' },
    ]);
    expect(r.files.size).toBe(0);
  });

  it('refuses an edit of an element an earlier edit deleted', () => {
    const r = applyTo(LAYERS, [
      { kind: 'delete', src: hero },
      { kind: 'style', src: refOf(LAYERS, '<h2>Hero'), prop: 'color', value: 'red' },
    ]);
    expect(r.applied).toEqual([0]);
    expect(r.refused).toEqual([{ index: 1, reason: 'moved' }]);
  });

  it('keeps CRLF line ends', () => {
    const crlf = LAYERS.replace(/\n/g, '\r\n');
    const h = refOf(crlf, '<section id="hero"');
    const p = refOf(crlf, '<section id="pricing"');
    expect(out(crlf, [{ kind: 'move', src: p, beforeSrc: h }])).toBe(LAYERS.replace(heroBlock + pricingBlock, pricingBlock + heroBlock).replace(/\n/g, '\r\n'));
    expect(out(crlf, [{ kind: 'delete', src: h }])).toBe(LAYERS.replace(heroBlock, '').replace(/\n/g, '\r\n'));
  });
});

describe('artifacts.applyDesignEdits input', () => {
  const schema = Commands['artifacts.applyDesignEdits'].input;
  const base = { id: 'a1', baseVersion: 1 };
  it('refuses a property outside the allow-list and an over-long or unsafe value', () => {
    expect(schema.safeParse({ ...base, edits: [{ kind: 'style', src: 'index.html:1', prop: 'font-size', value: '32px' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'style', src: 'index.html:1', prop: 'background-image', value: 'none' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'style', src: 'index.html:1', prop: 'color', value: 'x'.repeat(301) }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'style', src: 'index.html:1', prop: 'color', value: 'red; background: url(x)' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'text', src: 'index.html:1', prop: 'text', value: 'x'.repeat(5001) }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'attr', src: 'index.html:1', prop: 'onclick', value: 'x' }] }).success).toBe(false);
  });
  it('takes structural edits: a move names exactly one target, new ids are n<digits>, names are one line', () => {
    expect(schema.safeParse({ ...base, edits: [{ kind: 'move', src: 'index.html:1', beforeSrc: 'index.html:9' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'move', src: 'index.html:1' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'move', src: 'index.html:1', beforeSrc: 'index.html:9', intoSrc: 'index.html:4' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'duplicate', src: 'index.html:1', newId: 'n12' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'duplicate', src: 'index.html:1', newId: 'x"y' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'wrap', srcs: [], newId: 'n1' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'rename', src: 'index.html:1', value: 'Hero' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'rename', src: 'index.html:1', value: 'a<script>' }] }).success).toBe(false);
  });
});

describe('runDesignEdits (artifact store)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-design-edits-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(':memory:');
  let t = 1_000;
  const store = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), now: () => (t += 1_000) });
  const io = { metaOf: (id: string) => store.metaOf(id), files: (id: string, v?: number) => store.files(id, v), readFile: (id: string, p: string, v?: number) => store.readFile(id, p, v), writeFiles: (id: string, c: Parameters<ArtifactStore['writeFiles']>[1]) => store.writeFiles(id, c) };

  it('makes one version with the note, which the next read sees', async () => {
    const meta = await store.create({ title: 'Page', kind: 'design', content: PAGE });
    const src = srcOf(PAGE, 'h1', meta.entry);
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: meta.version,
      edits: [
        { kind: 'style', src, prop: 'font-size', value: '32px' },
        { kind: 'style', src, prop: 'color', value: '#1E2430' },
      ],
    });
    expect(r.applied).toBe(2);
    expect(r.meta?.version).toBe(meta.version + 1);
    const got = await store.get(meta.id);
    expect(got.versions.filter((v) => v.version > meta.version)).toHaveLength(1);
    expect(got.versions.find((v) => v.version === meta.version + 1)?.note).toBe('Edited in the Design panel: 2 changes');
    expect(got.content).toContain('style="font-size: 32px; margin: 0 0 8px; color: #1E2430;"');
  });

  it('gives conflict for a stale baseVersion, and Keep mine (over) writes on top', async () => {
    const meta = await store.create({ title: 'Page 2', kind: 'design', content: PAGE });
    const src = srcOf(PAGE, 'h2', meta.entry);
    await store.save(meta.id, PAGE.replace('A subtitle', 'Changed by an agent'));
    const edits: DesignEdit[] = [{ kind: 'style', src, prop: 'color', value: 'red' }];
    await expect(runDesignEdits(io, { id: meta.id, baseVersion: meta.version, edits })).rejects.toMatchObject({ code: 'conflict' });
    const r = await runDesignEdits(io, { id: meta.id, baseVersion: meta.version, edits, over: meta.version + 1 });
    expect(r.meta?.version).toBe(meta.version + 2);
    expect((await store.get(meta.id)).content).toContain('<h2 style="color: red;" id="sub">A subtitle</h2>');
  });

  it('writes nothing when every edit is refused', async () => {
    const meta = await store.create({ title: 'Page 3', kind: 'design', content: PAGE });
    const r = await runDesignEdits(io, { id: meta.id, baseVersion: meta.version, edits: [{ kind: 'style', src: `${meta.entry}:2`, prop: 'color', value: 'red' }] });
    expect(r).toEqual({ meta: null, applied: 0, refused: [{ index: 0, reason: 'moved' }] });
    expect(store.metaOf(meta.id).version).toBe(meta.version);
  });
});
