import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Commands } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import { IpcError, IpcRouter } from '../ipc/router.js';
import { designChanges, designChangesCommand, formatDesignChanges, LONG_LINE } from './design-changes.js';
import { excerptPair, lineDiff } from './line-diff.js';

const PAGE = ['<!doctype html>', '<html>', '<body>', '  <h1>Welcome</h1>', '  <p>Intro</p>', '  <footer>Old footer</footer>', '</body>', '</html>', ''].join('\n');
/** A 1×1 PNG, and the same with one byte changed (same size). */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const PNG2 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGBWjR9awAAAABJRU5ErkJggg==';

/** A minified stylesheet: one line of about 2,000 characters with `color:#1f6feb` in the middle. */
function minified(color: string): string {
  const rule = (k: number) => `.c${k}{margin:${k}px;padding:${k}px}`;
  const before = Array.from({ length: 40 }, (_, k) => rule(k)).join('');
  const after = Array.from({ length: 40 }, (_, k) => rule(k + 40)).join('');
  return `${before}.brand{color:${color};font-weight:600}${after}`;
}

describe('designChanges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oide-design-changes-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(':memory:');
  let t = Date.UTC(2026, 11, 8, 9, 0);
  const store = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (id) => db.projects.pathOf(id), now: () => (t += 60_000) });

  /** v1: index.html, logo.png, old.css, theme.css. v2..v4: the edits below, each with a note. */
  async function design() {
    const meta = await store.create({ title: 'Landing', kind: 'design', content: PAGE });
    const id = meta.id;
    const v1 = (
      await store.writeFiles(id, {
        files: [
          { path: 'logo.png', encoding: 'base64', data: PNG },
          { path: 'old.css', encoding: 'utf8', data: 'body { margin: 0; }\n' },
          { path: 'theme.css', encoding: 'utf8', data: minified('#1f6feb') },
        ],
        note: 'Base files',
      })
    ).version;
    await store.writeFiles(id, { files: [{ path: 'index.html', encoding: 'utf8', data: PAGE.replace('Welcome', 'Welcome back') }], note: 'Hero title', author: 'agent-1' });
    await store.writeFiles(id, { files: [{ path: 'logo.png', encoding: 'base64', data: PNG2 }, { path: 'new.css', encoding: 'utf8', data: 'a { color: red; }\n' }], deletes: ['old.css'], note: 'New logo,\nnew styles' });
    const last = await store.writeFiles(id, { files: [{ path: 'theme.css', encoding: 'utf8', data: minified('#0b5cd5') }] });
    return { id, v1, last: last.version };
  }

  it('lists notes, added, removed and changed files, with diffs', async () => {
    const { id, v1, last } = await design();
    const c = await designChanges(store, id, v1);
    expect(c.to).toBe(last);
    // Version notes in order, oldest first; a version without a note is still listed.
    expect(c.versions.map((v) => v.version)).toEqual([v1 + 1, v1 + 2, v1 + 3]);
    expect(c.versions.map((v) => v.note)).toEqual(['Hero title', 'New logo,\nnew styles', undefined]);
    expect(c.files.map((f) => [f.path, f.status])).toEqual([
      ['index.html', 'changed'],
      ['logo.png', 'changed'],
      ['new.css', 'added'],
      ['old.css', 'removed'],
      ['theme.css', 'changed'],
    ]);
    // A text change in index.html: a line diff with context.
    const html = c.files[0]!;
    expect(html).toMatchObject({ text: true, added: 1, removed: 1 });
    expect(html.diff).toBe(['  …', '  <body>', '-   <h1>Welcome</h1>', '+   <h1>Welcome back</h1>', '    <p>Intro</p>', '  …'].join('\n'));
    // A changed image: listed with its sizes, never diffed.
    expect(c.files[1]).toMatchObject({ text: false, added: 0, removed: 0, sizeBefore: 70, sizeAfter: 70 });
    expect(c.files[1]!.diff).toBeUndefined();
    // Added and removed files count their lines.
    expect(c.files[2]).toMatchObject({ added: 1, removed: 0, diff: '+ a { color: red; }' });
    expect(c.files[3]).toMatchObject({ added: 0, removed: 1, diff: '- body { margin: 0; }' });
    expect(c.added).toBe(3);
    expect(c.removed).toBe(3);

    const { text, cut } = formatDesignChanges(c);
    expect(cut).toBe(false);
    expect(text).toContain(`v${v1} → v${last}: 3 versions, 5 files changed, +3 −3 lines`);
    expect(text).toContain(`- v${v1 + 1} (agent-1, 2026-12-08 `);
    expect(text).toContain('Hero title');
    expect(text).toContain('New logo, new styles');
    expect(text.indexOf('Hero title')).toBeLessThan(text.indexOf('New logo'));
    expect(text).toContain('(no note)');
    expect(text).toContain('- `logo.png`: changed, binary (70 B → 70 B), not diffed');
    expect(text).toContain('- `old.css`: removed, −1 lines');
    expect(text).toContain('- `new.css`: added, +1 lines');
    expect(text).not.toContain('## `logo.png`');
  });

  it('shows only the changed span of a one-value change inside a 2,000-character line', async () => {
    const { id, last } = await design();
    const line = minified('#1f6feb');
    expect(line.length).toBeGreaterThan(1500);
    const c = await designChanges(store, id, last - 1, last);
    expect(c.files.map((f) => f.path)).toEqual(['theme.css']);
    const diff = c.files[0]!.diff!;
    const [was, now] = diff.split('\n');
    expect(was).toMatch(/^- ….*color:#1f6feb.*…$/);
    expect(now).toMatch(/^\+ ….*color:#0b5cd5.*…$/);
    expect(was!.length).toBeLessThan(LONG_LINE);
    expect(diff).not.toContain('.c0{');
    expect(formatDesignChanges(c).text).toContain('color:#0b5cd5');
  });

  it('cuts the diffs past max, keeping the summary, notes and file list', async () => {
    const { id, v1 } = await design();
    const c = await designChanges(store, id, v1);
    const full = formatDesignChanges(c).text;
    const { text, cut } = formatDesignChanges(c, { max: 800 });
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(800);
    expect(text.length).toBeLessThan(full.length);
    expect(text).toContain('3 versions, 5 files changed');
    expect(text).toContain('Hero title');
    expect(text).toContain('- `theme.css`: changed, +1 −1 lines');
    expect(text).toMatch(/line diffs .* left out: this list is limited to 800 characters/);
  });

  it('refuses from ≥ to, a missing version and a non-design artifact with invalid_input', async () => {
    const { id, v1, last } = await design();
    const code = async (p: Promise<unknown>) => {
      const e = await p.then(
        () => undefined,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(IpcError);
      return (e as IpcError).code;
    };
    expect(await code(designChanges(store, id, last))).toBe('invalid_input');
    expect(await code(designChanges(store, id, last, v1))).toBe('invalid_input');
    expect(await code(designChanges(store, id, v1, last + 5))).toBe('invalid_input');
    // No kept version between a gone `from` and `to`.
    rmSync(join(store.dirOf(id), '.versions', String(last - 1)), { recursive: true, force: true });
    expect(await code(designChanges(store, id, last - 1, last))).toBe('invalid_input');
    const doc = await store.create({ title: 'Notes', kind: 'doc', content: '# a' });
    await store.save(doc.id, '# b');
    expect(await code(designChanges(store, doc.id, 1, 2))).toBe('invalid_input');
    expect(await code(designChanges(store, 'missing', 1))).toBe('not_found');
  });

  it('lists the changes from the oldest kept version when `from` is no longer kept, instead of refusing', async () => {
    const pruning = new ArtifactStore({ db: db.database, appDataDir: dir, projectPath: (pid) => db.projects.pathOf(pid), now: () => (t += 60_000), keepVersions: () => 5 });
    const meta = await pruning.create({ title: 'Pricing', kind: 'design', content: PAGE });
    let last = meta.version;
    while (last < 8) last = (await pruning.save(meta.id, PAGE.replace('Intro', `Intro ${last + 1}`))).version;
    expect((await pruning.versions(meta.id)).map((v) => v.version)).toEqual([8, 7, 6, 5, 4]);
    const c = await designChanges(pruning, meta.id, 2);
    expect(c).toMatchObject({ from: 4, to: 8, notKept: 2 });
    expect(c.versions.map((v) => v.version)).toEqual([5, 6, 7, 8]);
    expect(c.files.map((f) => f.path)).toEqual(['index.html']);
    expect(formatDesignChanges(c).text).toContain('v2 is no longer kept; showing changes from v4.');
    // Through IPC: the fallback is in the result, never an error.
    const router = new IpcRouter();
    router.register('artifacts.designChanges', (input) => designChangesCommand(pruning, input));
    const res = await router.dispatch({ command: 'artifacts.designChanges', input: { id: meta.id, from: 1 } }, { senderId: 1, frameUrl: 'file:///app/index.html' });
    expect(res).toMatchObject({ ok: true, value: { from: 4, to: 8, notKept: 1, versions: 4 } });
    // A kept `from` names nothing.
    expect((await designChanges(pruning, meta.id, 5)).notKept).toBeUndefined();
  });

  it('artifacts.designChanges answers with the counts and text, and refuses with invalid_input', async () => {
    const { id, v1, last } = await design();
    const router = new IpcRouter();
    router.register('artifacts.designChanges', (input) => designChangesCommand(store, input));
    const meta = { senderId: 1, frameUrl: 'file:///app/index.html' };
    const call = (input: unknown) => router.dispatch({ command: 'artifacts.designChanges', input }, meta);
    const ok = await call({ id, from: v1 });
    expect(ok).toMatchObject({ ok: true, value: { from: v1, to: last, versions: 3, files: 5, added: 3, removed: 3, cut: false } });
    expect(await call({ id, from: last, to: last })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call({ id, from: v1, to: last + 1 })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    const doc = await store.create({ title: 'Doc', kind: 'doc', content: '# a' });
    await store.save(doc.id, '# b');
    expect(await call({ id: doc.id, from: 1, to: 2 })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });

  it('artifacts.designChanges validates its input and output', () => {
    const cmd = Commands['artifacts.designChanges'];
    expect(cmd.input.safeParse({ id: 'a', from: 0 }).success).toBe(false);
    expect(cmd.input.safeParse({ id: 'a', from: 2, to: 3 }).success).toBe(true);
    expect(cmd.output.safeParse({ from: 1, to: 2, versions: 1, files: 0, added: 0, removed: 0, text: '', cut: false }).success).toBe(true);
  });
});

describe('line-diff', () => {
  it('lineDiff keeps its output for card changes', () => {
    expect(lineDiff('x', 'x\ny')).toBe('  x\n+ y');
  });

  it('excerptPair shows the differing span with context', () => {
    const pad = 'x'.repeat(100);
    expect(excerptPair(`${pad}color:#1f6feb;${pad}`, `${pad}color:#0b5cd5;${pad}`, 6)).toEqual(['…olor:#1f6feb;xxxxx…', '…olor:#0b5cd5;xxxxx…']);
  });
});
