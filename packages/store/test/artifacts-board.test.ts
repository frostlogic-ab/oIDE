import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cardImageMarkdown, cardImagePath, parseBoard, serializeBoard, defaultBoard } from '@oide/protocol';
import { ArtifactError, ArtifactStore, openStore, type ArtifactChange } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup(keep?: number) {
  const s = openStore(':memory:');
  const repo = tempDir('oide-repo-');
  const appData = tempDir('oide-appdata-');
  const p = s.projects.open(repo, { name: 'oide' });
  const events: Array<{ id?: string } & Partial<ArtifactChange>> = [];
  let t = 1_000;
  const store = new ArtifactStore({
    db: s.database,
    appDataDir: appData,
    projectPath: (id) => s.projects.pathOf(id),
    now: () => (t += 1_000),
    onChange: (id, info) => events.push({ id, ...info }),
    ...(keep ? { keepVersions: () => keep } : {}),
    trusted: (id) => s.projects.get(id)?.trusted === true,
  });
  return { s, repo, p, store, events };
}

describe('ArtifactStore: kanban boards (ADR 0022)', () => {
  it('a new board is board.json with the default backlog, in the repo when asked', async () => {
    const { store, repo, p } = setup();
    const meta = await store.create({ title: 'Product Backlog', kind: 'board', projectId: p.id, location: 'repo' });
    expect(meta).toMatchObject({ kind: 'board', entry: 'board.json', version: 1, fileCount: 1 });
    const file = join(repo, '.oide', 'artifacts', 'product-backlog', 'board.json');
    expect(existsSync(file)).toBe(true);
    expect(parseBoard(readFileSync(file, 'utf8')).columns[0]!.name).toBe('Proposed');
    const { board } = await store.readBoard(meta.id);
    expect(board.properties.map((x) => x.name)).toEqual(['Priority', 'Effort', 'Type']);
  });

  it('updateBoard applies operations as one version, noted, attributed and announced', async () => {
    const { store, events } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    const added = await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Fix login', props: { Priority: 'P1' } }], { author: 'user' });
    expect(added.meta.version).toBe(2);
    const cardId = added.results[0]!.cardId!;
    const moved = await store.updateBoard(meta.id, [{ op: 'move_card', cardId, column: 'In review' }], { author: 'agent:a1', authorName: 'Login agent' });
    expect(moved.meta.version).toBe(3);
    const versions = await store.versions(meta.id);
    expect(versions[0]).toMatchObject({ version: 3, author: 'agent:a1', note: 'Moved "Fix login" to In review' });
    expect(versions[1]).toMatchObject({ version: 2, author: 'user', note: 'Added "Fix login" to Proposed' });
    expect(events.at(-1)).toMatchObject({ id: meta.id, change: 'saved', version: 3, author: 'agent:a1' });
    // The agent's write is in the uses log ("Agents using it").
    expect(store.uses(meta.id).some((u) => u.agentId === 'a1' && u.op === 'write')).toBe(true);
    const { board } = await store.readBoard(meta.id);
    expect(board.cards[0]!.column).toBe(board.columns.find((c) => c.name === 'In review')!.id);
  });

  it('concurrent updates from the user and an agent both land (no lost update)', async () => {
    const { store } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    await Promise.all(Array.from({ length: 8 }, (_, i) => store.updateBoard(meta.id, [{ op: 'add_card', title: `Card ${i}` }], { author: i % 2 ? 'user' : 'agent:a1' })));
    const { meta: after, board } = await store.readBoard(meta.id);
    expect(board.cards).toHaveLength(8);
    expect(after.version).toBe(9);
  });

  it('updateBoardFrom decides the batch from the board under the lock; an empty batch writes nothing', async () => {
    const { store } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    const cardId = (await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Fix login' }], { author: 'user' })).results[0]!.cardId!;
    // Queued behind a user's move: `make` sees the board after it.
    const user = store.updateBoard(meta.id, [{ op: 'move_card', cardId, column: 'Shipped' }], { author: 'user' });
    const seen: string[] = [];
    const oide = store.updateBoardFrom(
      meta.id,
      (b) => {
        const col = b.columns.find((c) => c.id === b.cards[0]!.column)!.name;
        seen.push(col);
        return col === 'Shipped' ? [] : [{ op: 'move_card', cardId, column: 'In review' }];
      },
      { author: 'oide', authorName: 'oIDE' },
    );
    await user;
    expect(await oide).toBeNull();
    expect(seen).toEqual(['Shipped']);
    expect((await store.readBoard(meta.id)).meta.version).toBe(3);
    const out = await store.updateBoardFrom(meta.id, () => [{ op: 'add_comment', cardId, text: 'Merged' }], { author: 'oide', authorName: 'oIDE' });
    expect(out?.meta.version).toBe(4);
    expect((await store.versions(meta.id))[0]).toMatchObject({ author: 'oide', note: 'Commented on "Fix login"' });
  });

  it('a refused operation writes nothing and says why', async () => {
    const { store } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    const err = await store.updateBoard(meta.id, [{ op: 'add_card', title: 'A' }, { op: 'delete_column', column: 'Nowhere' }], { author: 'user' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect((err as ArtifactError).code).toBe('invalid_input');
    expect((err as Error).message).toMatch(/No column "Nowhere"/);
    expect((await store.readBoard(meta.id)).meta.version).toBe(1);
  });

  it('updateBoard and readBoard refuse other kinds', async () => {
    const { store } = setup();
    const doc = await store.create({ title: 'Notes', kind: 'doc' });
    await expect(store.updateBoard(doc.id, [{ op: 'add_card', title: 'A' }], { author: 'user' })).rejects.toThrow(/not a board/);
    await expect(store.readBoard(doc.id)).rejects.toThrow(/not a board/);
  });

  it('saving content that is not a board is refused (raw writes are checked too)', async () => {
    const { store } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    await expect(store.save(meta.id, '{"type":"excalidraw"}')).rejects.toThrow(/Not an oIDE board/);
    await expect(store.create({ title: 'Bad', kind: 'board', content: 'nope' })).rejects.toThrow(/must be JSON/);
    const b = defaultBoard();
    const { roles: _roles, ...noRoles } = b;
    void _roles;
    const ok = await store.save(meta.id, serializeBoard({ ...noRoles, columns: b.columns.slice(0, 2) }));
    // A file whose roles name columns that are gone (a merge, a hand edit) is mended when read, not refused.
    await store.save(meta.id, serializeBoard({ ...b, columns: b.columns.slice(0, 1) }));
    expect((await store.readBoard(meta.id)).board.roles).toEqual({ done: [] });
    expect(ok.version).toBe(2);
  });

  it('keeps only the newest board snapshots; restoring a recent one still works', async () => {
    const { store } = setup(3);
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    for (let i = 0; i < 5; i++) await store.updateBoard(meta.id, [{ op: 'add_card', title: `Card ${i}` }], { author: 'user' });
    const versions = await store.versions(meta.id);
    expect(versions.map((v) => v.version)).toEqual([6, 5, 4]);
    const dir = store.dirOf(meta.id);
    expect(existsSync(join(dir, '.versions', '1'))).toBe(false);
    expect(existsSync(join(dir, '.versions', '3'))).toBe(false);
    expect(existsSync(join(dir, '.versions', '4'))).toBe(true);
    const restored = await store.restore(meta.id, 4);
    expect(restored.version).toBe(7);
    expect((await store.readBoard(meta.id)).board.cards).toHaveLength(3);
    // Other kinds keep the same number (ADR 0051).
    const doc = await store.create({ title: 'Notes', kind: 'doc' });
    for (let i = 0; i < 4; i++) await store.save(doc.id, `v${i}`);
    expect((await store.versions(doc.id)).map((v) => v.version)).toEqual([5, 4, 3]);
  });

  it('restoring a version that is no longer kept says so', async () => {
    const { store } = setup(2);
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    for (let i = 0; i < 3; i++) await store.updateBoard(meta.id, [{ op: 'add_card', title: `Card ${i}` }], { author: 'user' });
    await expect(store.restore(meta.id, 1)).rejects.toThrow(/no longer kept: oIDE keeps the newest 2 versions of each artifact\./);
  });

  it('a picked board.json is a board only when it holds one (an Excalidraw scene stays a whiteboard)', async () => {
    const { store } = setup();
    const { writeFileSync } = await import('node:fs');
    const a = tempDir('oide-import-');
    writeFileSync(join(a, 'board.json'), serializeBoard(defaultBoard()));
    writeFileSync(join(a, 'notes.md'), '# Notes');
    expect((await store.importFiles({ folderPath: a })).kind).toBe('board');
    const b = tempDir('oide-import-');
    writeFileSync(join(b, 'board.json'), JSON.stringify({ type: 'excalidraw', version: 2, elements: [] }));
    writeFileSync(join(b, 'notes.txt'), 'x');
    expect((await store.importFiles({ folderPath: b })).kind).not.toBe('board');
    // A design folder that carries a board.json stays a design.
    const c = tempDir('oide-import-');
    writeFileSync(join(c, 'board.json'), serializeBoard(defaultBoard()));
    writeFileSync(join(c, 'index.html'), '<!doctype html><title>Site</title>');
    expect((await store.importFiles({ folderPath: c })).kind).toBe('design');
  });

  it('a board.json file imports as a board', async () => {
    const { store } = setup();
    const dir = tempDir('oide-import-');
    const file = join(dir, 'board.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, serializeBoard(defaultBoard()));
    const meta = await store.importFile({ filePath: file });
    expect(meta).toMatchObject({ kind: 'board', entry: 'board.json' });
  });
});

describe('ArtifactStore: designs linked to cards (kanban-boards.md › Designs)', () => {
  const html = '<!doctype html><html><body><h1>Login</h1></body></html>';
  async function boardWithCard(store: ArtifactStore, projectId?: string) {
    const meta = await store.create({ title: 'Backlog', kind: 'board', ...(projectId ? { projectId } : {}) });
    const cardId = (await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Build login' }], { author: 'user' })).results[0]!.cardId!;
    return { meta, cardId };
  }

  it('links and unlinks a design: a round-trip, one version each, noted', async () => {
    const { store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    const sketch = await store.create({ title: 'Flow sketch', kind: 'whiteboard', projectId: p.id });
    await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: design.id }], { author: 'user' });
    // A whiteboard links too; linking the same design again changes nothing.
    await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: sketch.id }, { op: 'link_artifact', cardId, artifactId: design.id }], { author: 'agent:a1' });
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toEqual([design.id, sketch.id]);
    expect((await store.versions(meta.id))[1]).toMatchObject({ note: 'Linked a design to "Build login"' });
    await store.updateBoard(meta.id, [{ op: 'unlink_artifact', cardId, artifactId: design.id }], { author: 'user' });
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toEqual([sketch.id]);
    expect((await store.versions(meta.id))[0]).toMatchObject({ note: 'Unlinked a design from "Build login"' });
    await store.updateBoard(meta.id, [{ op: 'unlink_artifact', cardId, artifactId: sketch.id }], { author: 'user' });
    // No designs left: the field goes (the file stays as it was before any link).
    expect('designs' in (await store.readBoard(meta.id)).board.cards[0]!).toBe(false);
  });

  it('a card links at most 10 designs', async () => {
    const { store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    const ids: string[] = [];
    for (let i = 0; i < 11; i++) ids.push((await store.create({ title: `Screen ${i}`, kind: 'design', projectId: p.id, content: html })).id);
    await store.updateBoard(meta.id, [{ op: 'update_card', cardId, designs: ids.slice(0, 10) }], { author: 'user' });
    const err = await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: ids[10]! }], { author: 'user' }).catch((e: unknown) => e);
    expect((err as ArtifactError).code).toBe('invalid_input');
    expect((err as Error).message).toMatch(/at most 10 designs/);
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toHaveLength(10);
  });

  it("refuses a doc, an unknown id, another project's design and a repo design of an untrusted project, with a reason", async () => {
    const { s, store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    /** The refusal, or undefined when the link was saved. */
    const link = (artifactId: string): Promise<Error | undefined> =>
      store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId }], { author: 'agent:a1' }).then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    const doc = await store.create({ title: 'Spec', kind: 'doc', projectId: p.id });
    expect((await link(doc.id))?.message).toMatch(/Spec is a doc: a card links only designs and whiteboards/);
    expect((await link('no-such-design'))?.message).toMatch(/No design with id no-such-design/);
    // Another project's repo design (trusted or not): never on this board.
    const other = s.projects.open(tempDir('oide-other-'), { name: 'other', trusted: true });
    const theirs = await store.create({ title: 'Their screen', kind: 'design', projectId: other.id, location: 'repo', content: html });
    expect((await link(theirs.id))?.message).toMatch(/not available to this board/);
    // This project's repo design while the project is untrusted (SEC-26), then once it is trusted.
    const ours = await store.create({ title: 'Our screen', kind: 'design', projectId: p.id, location: 'repo', content: html });
    expect((await link(ours.id))?.message).toMatch(/not available to this board/);
    expect((await store.readBoard(meta.id)).meta.version).toBe(2);
    s.projects.setTrusted(p.id, true);
    expect(await link(ours.id)).toBeUndefined();
    // A design of no project (personal) is visible to every board.
    const personal = await store.create({ title: 'Personal', kind: 'design', content: html });
    expect(await link(personal.id)).toBeUndefined();
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toEqual([ours.id, personal.id]);
  });

  it('add_card and update_card set designs, checked the same way', async () => {
    const { store, p } = setup();
    const { meta } = await boardWithCard(store, p.id);
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    const doc = await store.create({ title: 'Spec', kind: 'doc', projectId: p.id });
    const out = await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Build signup', designs: [design.id, design.id] }], { author: 'agent:planner' });
    expect(out.board.cards.at(-1)!.designs).toEqual([design.id]);
    await expect(store.updateBoard(meta.id, [{ op: 'update_card', cardId: out.results[0]!.cardId!, designs: [design.id, doc.id] }], { author: 'user' })).rejects.toThrow(/Spec is a doc/);
  });

  it("cardsLinking finds the cards that link a design (the design's On cards)", async () => {
    const { store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    expect(await store.cardsLinking(design.id)).toEqual({ cards: [], total: 0, done: 0 });
    await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: design.id }], { author: 'user' });
    expect(await store.cardsLinking(design.id)).toEqual({ cards: [{ boardId: meta.id, boardTitle: 'Backlog', cardId, cardTitle: 'Build login', column: 'Proposed', done: false }], total: 1, done: 0 });
  });

  it('cardsLinking says where each card sits and whether it is done (the build progress)', async () => {
    const { store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: design.id }, { op: 'move_card', cardId, column: 'Shipped' }], { author: 'user' });
    expect(await store.cardsLinking(design.id)).toEqual({ cards: [expect.objectContaining({ cardId, column: 'Shipped', done: true })], total: 1, done: 1 });
  });

  it('cardsLinking lists at most `limit` cards but counts every one (progress past the cap)', async () => {
    const { store, p } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id });
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    const added = await store.updateBoard(meta.id, Array.from({ length: 5 }, (_, i) => ({ op: 'add_card' as const, title: `Card ${i}`, designs: [design.id] })), { author: 'user' });
    await store.updateBoard(meta.id, [{ op: 'move_card', cardId: added.results[4]!.cardId!, column: 'Shipped' }], { author: 'user' });
    const out = await store.cardsLinking(design.id, 3);
    expect(out.cards.map((c) => c.cardTitle)).toEqual(['Card 0', 'Card 1', 'Card 2']);
    expect(out).toMatchObject({ total: 5, done: 1 });
  });

  it('a deleted design leaves a dangling link: the board still reads, other edits still save, and it can be unlinked', async () => {
    const { store, p } = setup();
    const { meta, cardId } = await boardWithCard(store, p.id);
    const design = await store.create({ title: 'Login screen', kind: 'design', projectId: p.id, content: html });
    await store.updateBoard(meta.id, [{ op: 'link_artifact', cardId, artifactId: design.id }], { author: 'user' });
    await store.delete(design.id);
    expect(() => store.metaOf(design.id)).toThrow();
    // The link stays (the card panel shows "Design deleted"); it is not checked again on later edits.
    await store.updateBoard(meta.id, [{ op: 'update_card', cardId, title: 'Build the login' }], { author: 'user' });
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toEqual([design.id]);
    await store.updateBoard(meta.id, [{ op: 'unlink_artifact', cardId, artifactId: design.id }], { author: 'user' });
    expect((await store.readBoard(meta.id)).board.cards[0]!.designs).toBeUndefined();
  });
});

describe('ArtifactStore: card images (kanban-boards.md › Images)', () => {
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n, n, n]);
  const upload = (b: Buffer) => ({ path: cardImagePath(b)!, data: b.toString('base64') });

  it('saves a pasted image with the text that shows it, in one version, and drops it when no card shows it', async () => {
    const { store, repo, p } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id, location: 'repo' });
    const img = upload(png(1));
    const unused = upload(png(2));
    const added = await store.updateBoard(meta.id, [{ op: 'add_card', title: 'Fix header', body: `Like this:

${cardImageMarkdown(img.path)}` }], { author: 'user' }, { images: [img, unused] });
    expect(added.meta).toMatchObject({ version: 2, fileCount: 2 });
    const dir = join(repo, '.oide', 'artifacts', 'backlog');
    expect(readFileSync(join(dir, img.path))).toEqual(png(1));
    // An image the text does not show is never written.
    expect(existsSync(join(dir, unused.path))).toBe(false);
    expect((await store.readFile(meta.id, img.path)).encoding).toBe('base64');
    // Another change keeps it; the snapshots share the one file rather than copying it each version.
    const cardId = added.results[0]!.cardId!;
    await store.updateBoard(meta.id, [{ op: 'move_card', cardId, column: 'In progress' }], { author: 'agent:a1' });
    const v3 = join(dir, '.versions', '3', ...img.path.split('/'));
    expect(readFileSync(v3)).toEqual(png(1));
    expect(statSync(v3).nlink).toBeGreaterThan(1);
    // The text no longer shows it: the next version drops the file, History keeps it.
    const gone = await store.updateBoard(meta.id, [{ op: 'update_card', cardId, body: 'No picture' }], { author: 'agent:a1' });
    expect(gone.meta.fileCount).toBe(1);
    expect(existsSync(join(dir, img.path))).toBe(false);
    expect(existsSync(v3)).toBe(true);
  });

  it('refuses an image that does not hash to its name or is not an image, and writes nothing', async () => {
    const { store } = setup();
    const meta = await store.create({ title: 'Backlog', kind: 'board' });
    const real = upload(png(3));
    const forged = { path: real.path, data: png(4).toString('base64') };
    await expect(store.updateBoard(meta.id, [{ op: 'add_card', title: 'X', body: cardImageMarkdown(real.path) }], { author: 'user' }, { images: [forged] })).rejects.toThrow(/does not hold/);
    const svg = Buffer.from('<svg onload="x()"/>');
    const asPng = { path: real.path.replace(/[0-9a-f]{64}/, 'f'.repeat(64)), data: svg.toString('base64') };
    await expect(store.updateBoard(meta.id, [{ op: 'add_card', title: 'X', body: cardImageMarkdown(asPng.path) }], { author: 'user' }, { images: [asPng] })).rejects.toThrow(ArtifactError);
    expect((await store.readBoard(meta.id)).meta.version).toBe(1);
  });
});
