import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cardImageMarkdown, cardImagePath, type ArtifactKind } from '@oide/protocol';
import { ArtifactError, ArtifactStore, BOARD_KEEP_VERSIONS, DEFAULT_KEEP_VERSIONS, openStore, versionsKept } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup(keepVersions?: () => number | 'all') {
  const s = openStore(':memory:');
  const repo = tempDir('oide-repo-');
  const appData = tempDir('oide-appdata-');
  const p = s.projects.open(repo, { name: 'oide' });
  let t = 1_000;
  const store = new ArtifactStore({
    db: s.database,
    appDataDir: appData,
    projectPath: (id) => s.projects.pathOf(id),
    now: () => (t += 1_000),
    ...(keepVersions ? { keepVersions } : {}),
  });
  return { s, p, store };
}

const content = (kind: ArtifactKind, i: number): string =>
  kind === 'design'
    ? `<!doctype html><title>v${i}</title><p>${i}</p>`
    : kind === 'doc'
      ? `# Notes\n\nv${i}\n`
      : JSON.stringify({ type: 'excalidraw', version: 2, source: 'oide', elements: [], appState: { viewBackgroundColor: '#ffffff', note: i }, files: {} });

/** `create` is the first save; `saves - 1` more follow. */
async function saved(store: ArtifactStore, kind: ArtifactKind, saves: number) {
  const meta = await store.create({ title: `A ${kind}`, kind, content: content(kind, 1) });
  for (let i = 2; i <= saves; i++) await store.save(meta.id, content(kind, i));
  return meta;
}

const snapshots = (store: ArtifactStore, id: string) => readdirSync(join(store.dirOf(id), '.versions')).sort();

describe('ArtifactStore: every artifact keeps its newest N versions (ADR 0051)', () => {
  it.each(['design', 'doc', 'whiteboard'] as const)('a %s saved 5 times with a keep of 3 holds v3, v4 and v5', async (kind) => {
    const { store } = setup(() => 3);
    const meta = await saved(store, kind, 5);
    expect(snapshots(store, meta.id)).toEqual(['3', '4', '5', 'versions.json']);
    expect((await store.versions(meta.id)).map((v) => v.version)).toEqual([5, 4, 3]);
    expect(await store.readVersion(meta.id, 3)).toContain('3');
  });

  it("keeps every version of a design, doc or whiteboard with 'all'", async () => {
    const { store } = setup(() => 'all');
    for (const kind of ['design', 'doc', 'whiteboard'] as const) {
      const meta = await saved(store, kind, 6);
      expect((await store.versions(meta.id)).map((v) => v.version)).toEqual([6, 5, 4, 3, 2, 1]);
    }
  });

  it("a board keeps at most BOARD_KEEP_VERSIONS, 'all' included; a bad value falls back to the default", () => {
    expect(versionsKept('board', 'all')).toBe(BOARD_KEEP_VERSIONS);
    expect(versionsKept('board', 500)).toBe(BOARD_KEEP_VERSIONS);
    expect(versionsKept('board', 3)).toBe(3);
    expect(versionsKept('design', 'all')).toBe(Infinity);
    expect(versionsKept('doc', 500)).toBe(500);
    expect(versionsKept('doc')).toBe(DEFAULT_KEEP_VERSIONS);
    expect(versionsKept('whiteboard', 0)).toBe(DEFAULT_KEEP_VERSIONS);
    expect(versionsKept('whiteboard', Number.NaN)).toBe(DEFAULT_KEEP_VERSIONS);
    expect(versionsKept('design', 2.7)).toBe(2);
  });

  it('a board keeps the newest versions too', async () => {
    const { store } = setup(() => 2);
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    for (let i = 0; i < 3; i++) await store.updateBoard(meta.id, [{ op: 'add_card', title: `Card ${i}` }], { author: 'user' });
    expect(snapshots(store, meta.id)).toEqual(['3', '4', 'versions.json']);
  });

  it("the default keeps 50", async () => {
    const { store } = setup();
    const meta = await saved(store, 'doc', DEFAULT_KEEP_VERSIONS + 2);
    const versions = await store.versions(meta.id);
    expect(versions).toHaveLength(DEFAULT_KEEP_VERSIONS);
    expect(versions.at(-1)!.version).toBe(3);
  });

  it('a changed keep applies at the next save, and only then', async () => {
    let keep: number | 'all' = 'all';
    const { store } = setup(() => keep);
    const meta = await saved(store, 'doc', 5);
    keep = 2;
    // Lowering it deletes nothing yet: reads leave every snapshot in place.
    await store.versions(meta.id);
    await store.readVersion(meta.id, 1);
    expect(snapshots(store, meta.id)).toEqual(['1', '2', '3', '4', '5', 'versions.json']);
    await store.save(meta.id, content('doc', 6));
    expect(snapshots(store, meta.id)).toEqual(['5', '6', 'versions.json']);
    // Raising it brings nothing back, and the next saves keep more again.
    keep = 4;
    await store.save(meta.id, content('doc', 7));
    await store.save(meta.id, content('doc', 8));
    expect((await store.versions(meta.id)).map((v) => v.version)).toEqual([8, 7, 6, 5]);
  });

  it('a pruned version is refused by restore, readVersion, files and readFile with one message', async () => {
    const { store } = setup(() => 3);
    const meta = await saved(store, 'design', 5);
    const reads = [
      () => store.restore(meta.id, 2),
      () => store.readVersion(meta.id, 2),
      () => store.files(meta.id, 2),
      () => store.readFile(meta.id, 'index.html', 2),
    ];
    for (const read of reads) {
      const e = await read().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ArtifactError);
      expect(e).toMatchObject({ code: 'invalid_input', reason: 'no_content' });
      expect((e as Error).message).toBe('v2 of A design is no longer kept: oIDE keeps the newest 3 versions of each artifact.');
    }
    // A version above the current one keeps its own error.
    await expect(store.restore(meta.id, 6)).rejects.toThrow('A design has no v6.');
    await expect(store.files(meta.id, 6)).rejects.toThrow('Bad version');
    await expect(store.readFile(meta.id, 'index.html', 6)).rejects.toThrow('Bad version');
    // readVersion's own error for it is the missing file, never "no longer kept".
    const above = await store.readVersion(meta.id, 6).catch((x: unknown) => x);
    expect(above).not.toBeInstanceOf(ArtifactError);
    expect(above).toMatchObject({ code: 'ENOENT' });
    // A kept version still reads.
    expect((await store.files(meta.id, 3)).map((f) => f.path)).toEqual(['index.html']);
    expect((await store.readFile(meta.id, 'index.html', 3)).data).toContain('v3');
  });

  it('pruning only removes the snapshot folder: a card image shared by kept snapshots stays readable', async () => {
    const { store, p } = setup(() => 2);
    const meta = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id, location: 'repo' });
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7]);
    const img = { path: cardImagePath(bytes)!, data: bytes.toString('base64') };
    const added = await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Header', body: cardImageMarkdown(img.path) }], { author: 'user' }, { images: [img] });
    const cardId = added.results[0]!.cardId!;
    // v2 holds the image; v3 and v4 link to the same file; v2 is pruned at v4.
    await store.updateBoard(meta.id, [{ op: 'move_card', cardId, column: 'In progress' }], { author: 'user' });
    await store.updateBoard(meta.id, [{ op: 'update_card', cardId, title: 'Header bar' }], { author: 'user' });
    const dir = store.dirOf(meta.id);
    expect(snapshots(store, meta.id)).toEqual(['3', '4', 'versions.json']);
    const v3 = join(dir, '.versions', '3', ...img.path.split('/'));
    expect(readFileSync(v3)).toEqual(bytes);
    expect(statSync(v3).nlink).toBeGreaterThan(1);
    expect(readFileSync(join(dir, img.path))).toEqual(bytes);
    expect((await store.readFile(meta.id, img.path, 3)).data).toBe(img.data);
    expect((await store.readFile(meta.id, img.path)).data).toBe(img.data);
    expect(existsSync(join(dir, '.versions', '2'))).toBe(false);
  });
});
