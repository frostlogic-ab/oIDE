import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { cardImageMarkdown, cardImagePath } from '@oide/protocol';
import { ArtifactStore, openStore, type ArtifactChange } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

/** A copy that fails part-way (a full disk, a file locked by a virus scanner), switched on per test. */
const fault = vi.hoisted(() => ({ failAfter: -1, copies: 0 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const copyFile: typeof real.copyFile = async (...args) => {
    if (fault.failAfter >= 0 && fault.copies++ >= fault.failAfter) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return real.copyFile(...args);
  };
  return { ...real, copyFile, default: { ...real, copyFile } };
});

afterAll(cleanup);
afterEach(() => {
  fault.failAfter = -1;
  fault.copies = 0;
});

/** ArtifactStore.move (artifacts.md › Store › API): Personal ↔ the project's repository, id kept. */

function setup() {
  const s = openStore(':memory:');
  const repo = tempDir('oide-repo-');
  const appData = tempDir('oide-appdata-');
  const p = s.projects.open(repo, { name: 'oide' });
  const changes: Array<{ id?: string; info?: ArtifactChange }> = [];
  const store = new ArtifactStore({ db: s.database, appDataDir: appData, projectPath: (id) => s.projects.pathOf(id), onChange: (id, info) => changes.push({ ...(id ? { id } : {}), ...(info ? { info } : {}) }) });
  const personalRoot = join(appData, 'artifacts');
  const repoRoot = join(repo, '.oide', 'artifacts');
  return { s, repo, appData, p, store, changes, personalRoot, repoRoot };
}

const text = (path: string, data: string) => ({ path, encoding: 'utf8' as const, data });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const ls = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** Everything a reader sees of an artifact: meta (minus where it lives), files, versions and each version's entry. */
async function snapshot(store: ArtifactStore, id: string) {
  const { meta, content } = await store.read(id);
  const versions = await store.versions(id);
  const texts: Record<number, string> = {};
  for (const v of versions) texts[v.version] = await store.readVersion(id, v.version);
  const files = await store.files(id);
  const bytes: Record<string, unknown> = {};
  for (const f of files) bytes[f.path] = await store.readFile(id, f.path);
  return { id: meta.id, title: meta.title, kind: meta.kind, entry: meta.entry, version: meta.version, fileCount: meta.fileCount, createdAt: meta.createdAt, content, versions, texts, files, bytes };
}

describe('ArtifactStore.move', () => {
  it('moves a Personal design into the repository and back, keeping the id, every file and every version', async () => {
    const { store, p, changes, personalRoot, repoRoot } = setup();
    const art = await store.create({ title: 'Landing page', kind: 'design', content: '<!doctype html><title>v1</title>', projectId: p.id });
    await store.save(art.id, '<!doctype html><title>v2</title>', { note: 'Second' });
    await store.writeFiles(art.id, { files: [text('site.css', 'body{color:red}'), { path: 'shots/home.png', encoding: 'base64', data: PNG.toString('base64') }], note: 'Assets' });
    const before = await snapshot(store, art.id);
    expect(before.versions.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(ls(personalRoot)).toEqual(['landing-page']);

    changes.length = 0;
    const moved = await store.move(art.id, { location: 'repo' });
    expect(moved).toMatchObject({ id: art.id, location: 'repo', projectId: p.id, slug: 'landing-page', fileCount: 3, version: 3 });
    expect(await snapshot(store, art.id)).toEqual(before);
    const dir = join(repoRoot, 'landing-page');
    expect(store.dirOf(art.id)).toBe(dir);
    expect(ls(personalRoot)).toEqual([]);
    expect(ls(repoRoot)).toEqual(['landing-page']);
    expect(ls(join(dir, '.versions'))).toEqual(['1', '2', '3', 'versions.json']);
    expect(JSON.parse(readFileSync(join(dir, 'artifact.json'), 'utf8'))).toMatchObject({ id: art.id, location: 'repo', projectId: p.id, slug: 'landing-page' });
    expect(changes).toEqual([{ id: art.id, info: { change: 'moved', version: 3 } }]);

    // Back to Personal: it keeps the project it came from.
    const back = await store.move(art.id, { location: 'app-data' });
    expect(back).toMatchObject({ id: art.id, location: 'app-data', projectId: p.id, slug: 'landing-page' });
    expect(await snapshot(store, art.id)).toEqual(before);
    expect(store.dirOf(art.id)).toBe(join(personalRoot, 'landing-page'));
    expect(ls(repoRoot)).toEqual([]);
    expect(ls(personalRoot)).toEqual(['landing-page']);
    // Still saves as usual, as the next version.
    expect(await store.save(art.id, '<!doctype html><title>v4</title>')).toMatchObject({ version: 4, location: 'app-data' });
  });

  it('takes the given project for an artifact of none, and rescan finds it once at its new folder', async () => {
    const { store, p, repo, personalRoot, repoRoot } = setup();
    const doc = await store.create({ title: 'Notes', kind: 'doc', content: '# Notes\n' });
    expect(doc.projectId).toBeUndefined();
    const moved = await store.move(doc.id, { location: 'repo', projectId: p.id });
    expect(moved).toMatchObject({ location: 'repo', projectId: p.id });
    expect(await store.rescan([{ id: p.id, path: repo }])).toBe(1);
    const all = await store.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: doc.id, location: 'repo', projectId: p.id, slug: 'notes' });
    expect(store.dirOf(doc.id)).toBe(join(repoRoot, 'notes'));
    expect(ls(personalRoot)).toEqual([]);
  });

  it('a stale copy left by a crash after the index update is ignored by rescan', async () => {
    const { store, p, repo, personalRoot, repoRoot } = setup();
    const art = await store.create({ title: 'Spec', kind: 'doc', content: '# Spec\n', projectId: p.id });
    // Keep a copy of the old folder, as if removing it had not happened.
    const stale = tempDir('oide-stale-');
    const copy = (from: string, to: string) => {
      mkdirSync(to, { recursive: true });
      for (const e of readdirSync(from, { withFileTypes: true })) {
        if (e.isDirectory()) copy(join(from, e.name), join(to, e.name));
        else writeFileSync(join(to, e.name), readFileSync(join(from, e.name)));
      }
    };
    copy(join(personalRoot, 'spec'), stale);
    await store.move(art.id, { location: 'repo' });
    copy(stale, join(personalRoot, 'spec'));
    await store.rescan([{ id: p.id, path: repo }]);
    const all = await store.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: art.id, location: 'repo' });
    expect(store.dirOf(art.id)).toBe(join(repoRoot, 'spec'));
  });

  it('picks a free slug in the destination (-2 when the slug is taken)', async () => {
    const { store, p, repoRoot } = setup();
    await store.create({ title: 'Hero', kind: 'design', content: '<p>repo</p>', projectId: p.id, location: 'repo' });
    const mine = await store.create({ title: 'Hero', kind: 'design', content: '<p>mine</p>', projectId: p.id });
    const moved = await store.move(mine.id, { location: 'repo' });
    expect(moved.slug).toBe('hero-2');
    expect(ls(repoRoot)).toEqual(['hero', 'hero-2']);
    expect((await store.read(mine.id)).content).toBe('<p>mine</p>');
  });

  it('keeps oIDE notes in artifact.json and moves a linked artifact still at version 0', async () => {
    const { store, p, repoRoot } = setup();
    const linked = await store.createLinked({ url: 'https://claude.ai/public/artifacts/0d7c9f5e-1b2a-4c3d-9e8f-123456789abc', projectId: p.id });
    const moved = await store.move(linked.id, { location: 'repo' });
    expect(moved).toMatchObject({ version: 0, fileCount: 0, location: 'repo' });
    const onDisk = JSON.parse(readFileSync(join(repoRoot, moved.slug, 'artifact.json'), 'utf8')) as Record<string, unknown>;
    expect(onDisk.oideInternal).toEqual({ autoTitle: true, autoKind: true });
  });

  it('moves a board, card images and all; snapshots still share one image file', async () => {
    const { store, p, repoRoot } = setup();
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
    const img = { path: cardImagePath(png)!, data: png.toString('base64') };
    const added = await store.updateBoard(board.id, [{ op: 'add_card', title: 'Header', body: cardImageMarkdown(img.path) }], { author: 'user' }, { images: [img] });
    await store.updateBoard(board.id, [{ op: 'move_card', cardId: added.results[0]!.cardId!, column: 'In progress' }], { author: 'user' });
    const before = await snapshot(store, board.id);
    await store.move(board.id, { location: 'repo' });
    expect(await snapshot(store, board.id)).toEqual(before);
    const dir = join(repoRoot, 'backlog');
    const v2 = join(dir, '.versions', '2', ...img.path.split('/'));
    const v3 = join(dir, '.versions', '3', ...img.path.split('/'));
    expect(readFileSync(v3)).toEqual(png);
    if (statSync(v2).nlink > 1) expect(statSync(v3).ino).toBe(statSync(v2).ino);
  });

  it('never copies a symbolic link inside the folder', async () => {
    const { store, p, personalRoot, repoRoot } = setup();
    const art = await store.create({ title: 'Links', kind: 'design', content: '<p>x</p>', projectId: p.id });
    const outside = tempDir('oide-outside-');
    writeFileSync(join(outside, 'secret.css'), 'SECRET');
    try {
      symlinkSync(outside, join(personalRoot, 'links', 'assets'), 'junction');
      symlinkSync(outside, join(personalRoot, 'links', '.versions', '1', 'assets'), 'junction');
    } catch {
      return; // no link support here
    }
    await store.move(art.id, { location: 'repo' });
    expect(ls(join(repoRoot, 'links'))).toEqual(['.versions', 'artifact.json', 'index.html']);
    expect(ls(join(repoRoot, 'links', '.versions', '1'))).toEqual(['index.html']);
    expect(ls(outside)).toEqual(['secret.css']);
    expect((await store.files(art.id)).map((f) => f.path)).toEqual(['index.html']);
  });

  describe('refusals leave both folders and the index as they were', () => {
    async function unchanged(t: ReturnType<typeof setup>, run: () => Promise<unknown>, match: Record<string, unknown>) {
      const before = { list: await t.store.list(), personal: ls(t.personalRoot), repo: ls(t.repoRoot) };
      const n = t.changes.length;
      await expect(run()).rejects.toMatchObject(match);
      expect({ list: await t.store.list(), personal: ls(t.personalRoot), repo: ls(t.repoRoot) }).toEqual(before);
      expect(t.changes.length).toBe(n);
    }

    it('repo without a project (needs_project)', async () => {
      const t = setup();
      const art = await t.store.create({ title: 'Loose', kind: 'doc', content: 'x' });
      await unchanged(t, () => t.store.move(art.id, { location: 'repo' }), { name: 'ArtifactError', code: 'invalid_input', reason: 'needs_project' });
    });

    it('an unknown project fails like root() does', async () => {
      const t = setup();
      const art = await t.store.create({ title: 'Loose', kind: 'doc', content: 'x' });
      await unchanged(t, () => t.store.move(art.id, { location: 'repo', projectId: 'p_nope' }), { message: 'Unknown project p_nope' });
    });

    it('the location it is already in (same_location)', async () => {
      const t = setup();
      const mine = await t.store.create({ title: 'Mine', kind: 'doc', content: 'x', projectId: t.p.id });
      const shared = await t.store.create({ title: 'Shared', kind: 'doc', content: 'x', projectId: t.p.id, location: 'repo' });
      await unchanged(t, () => t.store.move(mine.id, { location: 'app-data' }), { code: 'invalid_input', reason: 'same_location' });
      await unchanged(t, () => t.store.move(shared.id, { location: 'repo' }), { code: 'invalid_input', reason: 'same_location' });
    });

    it('a design following a Personal doc, moved into the repository', async () => {
      const t = setup();
      const doc = await t.store.create({ title: 'Brand rules', kind: 'doc', content: '# Rules', projectId: t.p.id });
      const design = await t.store.create({ title: 'Home', kind: 'design', content: '<p>home</p>', projectId: t.p.id });
      await t.store.setDesignRules(design.id, { source: 'artifact', artifactId: doc.id });
      await unchanged(t, () => t.store.move(design.id, { location: 'repo' }), { code: 'invalid_input', message: expect.stringMatching(/Brand rules.*Move the doc into the project first/) });
      // Once the doc is in the repository, the design may follow it there.
      await t.store.move(doc.id, { location: 'repo' });
      expect(await t.store.move(design.id, { location: 'repo' })).toMatchObject({ location: 'repo', designRules: { source: 'artifact', artifactId: doc.id } });
    });

    it('a doc followed by a repo design, moved out of the repository', async () => {
      const t = setup();
      const doc = await t.store.create({ title: 'Brand rules', kind: 'doc', content: '# Rules', projectId: t.p.id, location: 'repo' });
      const design = await t.store.create({ title: 'Checkout', kind: 'design', content: '<p>pay</p>', projectId: t.p.id, location: 'repo' });
      await t.store.setDesignRules(design.id, { source: 'artifact', artifactId: doc.id });
      await unchanged(t, () => t.store.move(doc.id, { location: 'app-data' }), { code: 'invalid_input', message: expect.stringMatching(/"Checkout".*follows this doc/) });
      // With the design's rules changed, the doc may go.
      await t.store.setDesignRules(design.id, undefined);
      expect(await t.store.move(doc.id, { location: 'app-data' })).toMatchObject({ location: 'app-data' });
    });
  });

  it('a copy that fails part-way leaves the original readable and nothing half-copied indexed', async () => {
    const t = setup();
    const art = await t.store.create({ title: 'Deck', kind: 'design', content: '<!doctype html><title>v1</title>', projectId: t.p.id });
    await t.store.writeFiles(art.id, { files: [text('a.css', 'a{}'), text('b.css', 'b{}')] });
    const before = await snapshot(t.store, art.id);
    const list = await t.store.list();
    fault.failAfter = 3;
    await expect(t.store.move(art.id, { location: 'repo' })).rejects.toThrow(/ENOSPC/);
    fault.failAfter = -1;
    expect(await snapshot(t.store, art.id)).toEqual(before);
    expect(await t.store.list()).toEqual(list);
    expect(t.store.dirOf(art.id)).toBe(join(t.personalRoot, 'deck'));
    // No temp folder or half artifact is left in the repository.
    expect(ls(t.repoRoot)).toEqual([]);
    expect(await t.store.rescan([{ id: t.p.id, path: t.repo }])).toBe(1);
    // And it can be moved once the disk is fine again.
    expect(await t.store.move(art.id, { location: 'repo' })).toMatchObject({ location: 'repo' });
  });
});
