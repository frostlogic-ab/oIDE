import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Commands, type DesignEdit } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { applyDesignEditsToFiles, mergeStyle, runDesignEdits } from './design-edits.js';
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
});

describe('runDesignEdits (artifact store)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-design-edits-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(':memory:');
  let t = 1_000;
  const store = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), now: () => (t += 1_000) });
  const io = { metaOf: (id: string) => store.metaOf(id), readFile: (id: string, p: string, v?: number) => store.readFile(id, p, v), writeFiles: (id: string, c: Parameters<ArtifactStore['writeFiles']>[1]) => store.writeFiles(id, c) };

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
