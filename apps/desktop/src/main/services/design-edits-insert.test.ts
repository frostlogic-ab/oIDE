import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Commands, DESIGN_INSERT_JSX, DESIGN_INSERT_TEMPLATES, designAssetName, designImageHtml, designInsertKind, freeAssetPath, type DesignEdit } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { applyDesignEditsToFiles, designAssets, relativeRef, runDesignEdits } from './design-edits.js';
import { withSourceMap } from './design-source-map.js';

const PAGE = `<!doctype html>
<html>
<body>
  <main>
    <h1>Hello</h1>
    <section class="cards">
      <p>First</p>
    </section>
  </main>
</body>
</html>
`;

/** The `data-oide-src` of the first served element with this tag (what the frame would report). */
function srcOf(html: string, tag: string, path = 'index.html'): string {
  const served = withSourceMap(html, path).html;
  const m = new RegExp(`<${tag}\\b[^>]*? data-oide-src="([^"]+)"|<${tag} data-oide-src="([^"]+)"`).exec(served);
  if (!m) throw new Error(`no ${tag}`);
  return (m[1] ?? m[2])!;
}

const apply = (edits: DesignEdit[], files: Record<string, string> = { 'index.html': PAGE }) => applyDesignEditsToFiles(edits, (p) => files[p]);

describe('insert (fixed templates)', () => {
  it('inserts a Frame into the selected container as its last child, on a line of its own', () => {
    const section = srcOf(PAGE, 'section');
    const r = apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.frame, intoSrc: section, newId: 'n1' }]);
    expect(r.refused).toEqual([]);
    expect(r.files.get('index.html')).toContain(`    <section class="cards">\n      <p>First</p>\n      ${DESIGN_INSERT_TEMPLATES.frame}\n    </section>`);
    expect(DESIGN_INSERT_TEMPLATES.frame).toContain('display: flex; flex-direction: column; padding: 16px; gap: 8px;');
  });

  it('inserts after the selected element, and at the end of body with nothing selected', () => {
    const h1 = srcOf(PAGE, 'h1');
    const after = apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, afterSrc: h1, newId: 'n1' }]);
    expect(after.files.get('index.html')).toContain('    <h1>Hello</h1>\n    <p>Text</p>\n    <section');
    const end = apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.divider, page: 'index.html', newId: 'n1' }]);
    expect(end.files.get('index.html')).toContain('  </main>\n  <hr>\n</body>');
  });

  it('inserts right before an element (an Assets drop, a placing click), indented like it', () => {
    const section = srcOf(PAGE, 'section');
    const r = apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, beforeSrc: section, newId: 'n1' }]);
    expect(r.refused).toEqual([]);
    expect(r.files.get('index.html')).toContain('    <h1>Hello</h1>\n    <p>Text</p>\n    <section class="cards">');
    // Before the body itself: refused.
    expect(apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, beforeSrc: srcOf(PAGE, 'body'), newId: 'n1' }]).refused[0]?.reason).toBe('unsupported');
  });

  it('names the new element <path>:<newId>, so a later edit of the call (its text) reaches it', () => {
    const r = apply([
      { kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, page: 'index.html', newId: 'n4' },
      { kind: 'text', src: 'index.html:n4', prop: 'text', value: 'Welcome' },
    ]);
    expect(r.refused).toEqual([]);
    expect(r.files.get('index.html')).toContain('  <p>Welcome</p>\n</body>');
  });

  it('appends to a page with no body written (a fragment)', () => {
    const r = apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.button, page: 'card.html', newId: 'n1' }], { 'card.html': '<div class="card">A</div>\n' });
    expect(r.files.get('card.html')).toBe('<div class="card">A</div>\n<button type="button">Button</button>\n');
  });

  it('refuses HTML that is not one of the fixed templates or a block', () => {
    const section = srcOf(PAGE, 'section');
    for (const html of ['<script>alert(1)</script>', '<p onclick="x()">Text</p>', `${DESIGN_INSERT_TEMPLATES.text} `, '<img src="https://example.com/x.png" alt="">', '<img src="assets/x.png" alt="" onerror="x()">']) {
      const r = apply([{ kind: 'insert', html, intoSrc: section, newId: 'n1' }]);
      expect(r.refused, html).toEqual([{ index: 0, reason: 'unsupported' }]);
      expect(r.files.size).toBe(0);
    }
    expect(designInsertKind(designImageHtml('assets/hero.png', 'A "quoted" <alt>'))).toBe('image');
  });

  it('refuses inserting into a void element, html or head, and after body', () => {
    const page = '<html><head><title>x</title></head><body><img src="a.png" alt=""><p>x</p></body></html>';
    const img = srcOf(page, 'img');
    const head = srcOf(page, 'head');
    const body = srcOf(page, 'body');
    expect(apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, intoSrc: img, newId: 'n1' }], { 'index.html': page }).refused[0]?.reason).toBe('unsupported');
    expect(apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, intoSrc: head, newId: 'n1' }], { 'index.html': page }).refused[0]?.reason).toBe('unsupported');
    expect(apply([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, afterSrc: body, newId: 'n1' }], { 'index.html': page }).refused[0]?.reason).toBe('unsupported');
  });

  it('the IPC schema takes exactly one place and one of html and block', () => {
    const schema = Commands['artifacts.applyDesignEdits'].input;
    const base = { id: 'a1', baseVersion: 1 };
    expect(schema.safeParse({ ...base, edits: [{ kind: 'insert', html: '<p>Text</p>', page: 'index.html', newId: 'n1' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'insert', html: '<p>Text</p>', page: 'index.html', intoSrc: 'index.html:4', newId: 'n1' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'insert', html: '<p>Text</p>', block: 'a.html:3', page: 'index.html', newId: 'n1' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'insert', page: 'index.html', newId: 'n1' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'image', src: 'index.html:4', value: 'assets/x.png' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'image', src: 'index.html:4', value: 'javascript:alert(1)' }] }).success).toBe(false);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'block', src: 'index.html:4', value: 'Card' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'block', src: 'index.html:4', value: 'Card' }], assets: [{ path: 'assets/x.png', data: 'aGk=' }] }).success).toBe(true);
    expect(schema.safeParse({ ...base, edits: [{ kind: 'block', src: 'index.html:4', value: 'Card' }], assets: [{ path: 'index.html', data: 'aGk=' }] }).success).toBe(false);
  });
});

describe('images and blocks (pure)', () => {
  it('names assets safely and de-duplicates them', () => {
    expect(designAssetName('C:\\Users\\me\\My photo (1).PNG')).toBe('My-photo-1.png');
    expect(designAssetName('notes.txt')).toBeNull();
    expect(freeAssetPath('hero.png', ['assets/hero.png', 'assets/HERO-2.png'])).toBe('assets/hero-3.png');
    expect(relativeRef('pages/about.html', 'assets/hero 1.png')).toBe('../assets/hero%201.png');
    expect(relativeRef('index.html', 'assets/hero.png')).toBe('assets/hero.png');
  });

  it('Replace image points the img at the image, keeps its alt and drops its srcset', () => {
    const page = '<body>\n  <img src="old.png" srcset="old@2x.png 2x" alt="A hero">\n</body>\n';
    const img = srcOf(page, 'img');
    const r = applyDesignEditsToFiles([{ kind: 'image', src: img, value: 'assets/new.png' }], (p) => (p === 'index.html' ? page : undefined), {
      image: (p) => (p === 'assets/new.png' ? p : undefined),
      block: () => undefined,
    });
    expect(r.files.get('index.html')).toBe('<body>\n  <img src="assets/new.png" alt="A hero">\n</body>\n');
    expect([...r.images]).toEqual(['assets/new.png']);
    // Not an img, or an image the design does not have.
    expect(apply([{ kind: 'image', src: srcOf(PAGE, 'h1'), value: 'assets/new.png' }]).refused[0]?.reason).toBe('unsupported');
    expect(applyDesignEditsToFiles([{ kind: 'image', src: img, value: 'assets/none.png' }], () => page).refused[0]?.reason).toBe('missing');
  });

  it('Make a block writes data-oide-block, and an empty name removes it', () => {
    const section = srcOf(PAGE, 'section');
    const r = apply([{ kind: 'block', src: section, value: 'Card list' }]);
    expect(r.files.get('index.html')).toContain('<section data-oide-block="Card list" class="cards">');
    const again = apply([{ kind: 'block', src: section, value: '' }], { 'index.html': r.files.get('index.html')! });
    expect(again.files.get('index.html')).toBe(PAGE);
  });
});

describe('insert in a React design', () => {
  const APP = `export default function App() {
  return (
    <main>
      <h1>Hi</h1>
    </main>
  );
}
`;
  const LIST = `export default function App() {
  const items = ['a'];
  return (
    <ul>
      {items.map((i) => <li key={i}>{i}</li>)}
    </ul>
  );
}
`;
  it('inserts a template JSX into a static parent, and refuses one whose children are code', () => {
    const r = applyDesignEditsToFiles([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.frame, intoSrc: 'App.jsx:3:5', newId: 'n1' }], (p) => (p === 'App.jsx' ? APP : undefined));
    expect(r.refused).toEqual([]);
    expect(r.files.get('App.jsx')).toContain(`      <h1>Hi</h1>\n      ${DESIGN_INSERT_JSX.frame}\n    </main>`);
    const list = applyDesignEditsToFiles([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, intoSrc: 'App.jsx:4:5', newId: 'n1' }], (p) => (p === 'App.jsx' ? LIST : undefined));
    expect(list.refused).toEqual([{ index: 0, reason: 'expression' }]);
    // After an element, at the end of the root, an image or a block: the agent's.
    const after = applyDesignEditsToFiles([{ kind: 'insert', html: DESIGN_INSERT_TEMPLATES.text, afterSrc: 'App.jsx:4:7', newId: 'n1' }], (p) => (p === 'App.jsx' ? APP : undefined));
    expect(after.refused).toEqual([{ index: 0, reason: 'unsupported' }]);
  });
});

describe('runDesignEdits with images and blocks (artifact store)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-design-insert-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(':memory:');
  let t = 1_000;
  const store = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), now: () => (t += 1_000) });
  const io = {
    metaOf: (id: string) => store.metaOf(id),
    files: (id: string, v?: number) => store.files(id, v),
    readFile: (id: string, p: string, v?: number) => store.readFile(id, p, v),
    writeFiles: (id: string, c: Parameters<ArtifactStore['writeFiles']>[1]) => store.writeFiles(id, c),
  };
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString('base64');
  const ABOUT = `<!doctype html>
<html>
<body>
  <div class="wrap">
    <article class="card" data-oide-block="Card">
      <h3>Title</h3>
      <p>Body</p>
    </article>
  </div>
</body>
</html>
`;

  it('copies an image into assets/ (the name de-duplicated) and references it relative to the page', async () => {
    const meta = await store.create({ title: 'Images', kind: 'design', content: PAGE });
    const v2 = await store.writeFiles(meta.id, {
      files: [
        { path: 'assets/photo.png', encoding: 'base64', data: PNG },
        { path: 'pages/about.html', encoding: 'utf8', data: ABOUT },
      ],
    });
    const wrap = srcOf(ABOUT, 'div', 'pages/about.html');
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: v2.version,
      edits: [{ kind: 'insert', html: designImageHtml('assets/photo.png', ''), intoSrc: wrap, newId: 'n1' }],
      assets: [{ path: 'assets/photo.png', data: PNG }],
    });
    expect(r.applied).toBe(1);
    const files = (await store.files(meta.id)).map((f) => f.path);
    expect(files).toContain('assets/photo-2.png');
    expect((await store.readFile(meta.id, 'assets/photo-2.png')).data).toBe(PNG);
    expect((await store.readFile(meta.id, 'pages/about.html')).data).toContain('  </article>\n    <img src="../assets/photo-2.png" alt="">\n  </div>');
    // The image the page had is untouched.
    expect((await store.readFile(meta.id, 'assets/photo.png')).data).toBe(PNG);
  });

  it('writes no image when the insert naming it is refused', async () => {
    const meta = await store.create({ title: 'Images 2', kind: 'design', content: PAGE });
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: meta.version,
      edits: [{ kind: 'insert', html: designImageHtml('assets/new.png'), intoSrc: `${meta.entry}:3`, newId: 'n1' }],
      assets: [{ path: 'assets/new.png', data: PNG }],
    });
    expect(r.meta).toBeNull();
    expect((await store.files(meta.id)).map((f) => f.path)).not.toContain('assets/new.png');
  });

  it('inserts a copy of a block from another page: its own HTML, without its mark or data-oide-src', async () => {
    const meta = await store.create({ title: 'Blocks', kind: 'design', content: PAGE });
    const v2 = await store.writeFiles(meta.id, { files: [{ path: 'pages/about.html', encoding: 'utf8', data: ABOUT }] });
    const assets = await designAssets(io, { id: meta.id });
    expect(assets.blocks).toEqual([{ name: 'Card', file: 'pages/about.html', src: srcOf(ABOUT, 'article', 'pages/about.html'), tag: 'article', html: expect.stringMatching(/^<article data-name="Card" class="card">/) }]);
    const block = assets.blocks[0]!.src;
    const section = srcOf(PAGE, 'section', meta.entry);
    const r = await runDesignEdits(io, { id: meta.id, baseVersion: v2.version, edits: [{ kind: 'insert', block, intoSrc: section, newId: 'n1' }] });
    expect(r.applied).toBe(1);
    const page = (await store.readFile(meta.id, meta.entry)).data;
    expect(page).toContain(`    <section class="cards">
      <p>First</p>
      <article data-name="Card" class="card">
        <h3>Title</h3>
        <p>Body</p>
      </article>
    </section>`);
    expect(page).not.toContain('data-oide-src');
    expect(page).not.toContain('data-oide-block');
  });

  it('inserts an element marked a block in the same save, and refuses one that is not a block', async () => {
    const meta = await store.create({ title: 'Blocks 2', kind: 'design', content: PAGE });
    const h1 = srcOf(PAGE, 'h1', meta.entry);
    const section = srcOf(PAGE, 'section', meta.entry);
    const refused = await runDesignEdits(io, { id: meta.id, baseVersion: meta.version, edits: [{ kind: 'insert', block: h1, intoSrc: section, newId: 'n1' }] });
    expect(refused.refused).toEqual([{ index: 0, reason: 'unsupported' }]);
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: meta.version,
      edits: [
        { kind: 'block', src: h1, value: 'Heading' },
        { kind: 'insert', block: h1, intoSrc: section, newId: 'n1' },
      ],
    });
    expect(r.applied).toBe(2);
    const page = (await store.readFile(meta.id, meta.entry)).data;
    expect(page).toContain('<h1 data-oide-block="Heading">Hello</h1>');
    expect(page).toContain('      <h1 data-name="Heading">Hello</h1>\n    </section>');
  });

  it('lists the design images in Assets', async () => {
    const meta = await store.create({ title: 'Assets', kind: 'design', content: PAGE });
    await store.writeFiles(meta.id, { files: [{ path: 'assets/a.png', encoding: 'base64', data: PNG }, { path: 'img/b.svg', encoding: 'utf8', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' }] });
    const a = await designAssets(io, { id: meta.id });
    expect(a.images.map((i) => i.path)).toEqual(['assets/a.png', 'img/b.svg']);
    expect(a.blocks).toEqual([]);
  });
});

describe('review fixes: any image of the design, nested blocks, URLs of a block moved to another folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-design-insert-2-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(':memory:');
  let t = 1_000;
  const store = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), now: () => (t += 1_000) });
  const io = {
    metaOf: (id: string) => store.metaOf(id),
    files: (id: string, v?: number) => store.files(id, v),
    readFile: (id: string, p: string, v?: number) => store.readFile(id, p, v),
    writeFiles: (id: string, c: Parameters<ArtifactStore['writeFiles']>[1]) => store.writeFiles(id, c),
  };
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  const read = (id: string, path: string) => store.readFile(id, path).then((c) => c.data);

  it('inserts and points an img at an image Assets lists outside assets/ or with a space in its name', async () => {
    const about = '<body>\n  <main>\n    <img src="x.png" alt="Team">\n  </main>\n</body>\n';
    const meta = await store.create({ title: 'Any image', kind: 'design', content: PAGE });
    const v2 = await store.writeFiles(meta.id, {
      files: [
        { path: 'img/logo.png', encoding: 'base64', data: PNG },
        { path: 'assets/My Photo.png', encoding: 'base64', data: PNG },
        { path: 'pages/about.html', encoding: 'utf8', data: about },
      ],
    });
    const listed = (await designAssets(io, { id: meta.id })).images.map((i) => i.path);
    expect(listed).toEqual(['assets/My Photo.png', 'img/logo.png']);
    const main = srcOf(about, 'main', 'pages/about.html');
    const img = srcOf(about, 'img', 'pages/about.html');
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: v2.version,
      edits: [
        { kind: 'insert', html: designImageHtml('img/logo.png'), intoSrc: main, newId: 'n1' },
        { kind: 'image', src: img, value: 'assets/My Photo.png' },
      ],
    });
    expect(r.refused).toEqual([]);
    const text = await read(meta.id, 'pages/about.html');
    expect(text).toContain('<img src="../assets/My%20Photo.png" alt="Team">');
    expect(text).toContain('    <img src="../img/logo.png" alt="">\n  </main>');
    // An image the version does not have is still refused.
    const gone = await runDesignEdits(io, { id: meta.id, baseVersion: v2.version + 1, edits: [{ kind: 'insert', html: designImageHtml('img/none.png'), intoSrc: main, newId: 'n1' }] });
    expect(gone.refused).toEqual([{ index: 0, reason: 'missing' }]);
  });

  it('a block holding another block is copied without either mark, so Assets lists each block once', async () => {
    const page = '<body>\n  <section data-oide-block="Hero">\n    <div data-oide-block="CTA">Go</div>\n  </section>\n  <footer></footer>\n</body>\n';
    const meta = await store.create({ title: 'Nested', kind: 'design', content: page });
    const hero = srcOf(page, 'section', meta.entry);
    const footer = srcOf(page, 'footer', meta.entry);
    const r = await runDesignEdits(io, {
      id: meta.id,
      baseVersion: meta.version,
      edits: [
        { kind: 'insert', block: hero, intoSrc: footer, newId: 'n1' },
        { kind: 'insert', block: hero, intoSrc: footer, newId: 'n2' },
      ],
    });
    expect(r.applied).toBe(2);
    expect((await read(meta.id, meta.entry)).match(/data-oide-block/g)).toHaveLength(2);
    expect((await designAssets(io, { id: meta.id })).blocks.map((b) => b.name)).toEqual(['Hero', 'CTA']);
  });

  it("a block copied to a page in another folder follows its relative URLs (src, href, srcset, url()); others stay", async () => {
    const about = `<body>
  <article data-oide-block="Card" style="background: url('../assets/bg.png') no-repeat">
    <img src="../assets/a.png" srcset="../assets/a.png 1x, ../assets/a@2x.png 2x" alt="">
    <a href="team.html#people">Team</a>
    <a href="https://example.com/x">Site</a>
    <a href="#top">Top</a>
    <a href="../../outside.html">Out</a>
  </article>
</body>
`;
    const meta = await store.create({ title: 'Rebase', kind: 'design', content: PAGE });
    const v2 = await store.writeFiles(meta.id, { files: [{ path: 'pages/about.html', encoding: 'utf8', data: about }] });
    const block = srcOf(about, 'article', 'pages/about.html');
    const r = await runDesignEdits(io, { id: meta.id, baseVersion: v2.version, edits: [{ kind: 'insert', block, page: meta.entry, newId: 'n1' }] });
    expect(r.applied).toBe(1);
    const text = await read(meta.id, meta.entry);
    expect(text).toContain(`<article data-name="Card" style="background: url('assets/bg.png') no-repeat">`);
    expect(text).toContain('<img src="assets/a.png" srcset="assets/a.png 1x, assets/a@2x.png 2x" alt="">');
    expect(text).toContain('<a href="pages/team.html#people">Team</a>');
    expect(text).toContain('<a href="https://example.com/x">Site</a>');
    expect(text).toContain('<a href="#top">Top</a>');
    expect(text).toContain('<a href="../../outside.html">Out</a>');
    // The copy Assets shows live is written for a page at the design's root.
    expect((await designAssets(io, { id: meta.id })).blocks[0]?.html).toContain('<img src="assets/a.png"');
  });
});
