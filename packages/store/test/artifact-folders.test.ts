import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ARTIFACT_FOLDER_LIMITS } from '@oide/protocol';
import { ArtifactFolderError, ArtifactStore, openStore } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup() {
  const s = openStore(':memory:');
  const repo = tempDir('oide-folders-repo-');
  const p = s.projects.open(repo, { name: 'oide' });
  const store = new ArtifactStore({ db: s.database, appDataDir: tempDir('oide-folders-appdata-'), projectPath: (id) => s.projects.pathOf(id) });
  return { s, f: s.artifactFolders, store, repo, p };
}

const refused = (fn: () => unknown, reason: string, code?: string) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ArtifactFolderError);
    expect((e as ArtifactFolderError).reason).toBe(reason);
    if (code) expect((e as ArtifactFolderError).code).toBe(code);
    return;
  }
  throw new Error(`expected a refusal (${reason})`);
};

/** A chain of `n` folders, each inside the one before; the last is returned first. */
function chain(f: ReturnType<typeof setup>['f'], n: number, prefix = 'L') {
  const ids: string[] = [];
  for (let i = 1; i <= n; i++) ids.push(f.create(`${prefix}${i}`, ids.at(-1)).id);
  return ids;
}

describe('ArtifactFoldersRepo (ADR 0053)', () => {
  it('creates top-level and nested folders, trimmed, and lists them', () => {
    const { f } = setup();
    const specs = f.create('  Specs  ');
    expect(specs).toMatchObject({ name: 'Specs' });
    expect(specs.parentId).toBeUndefined();
    const ui = f.create('UI', specs.id);
    expect(ui).toMatchObject({ name: 'UI', parentId: specs.id });
    expect(f.list()).toEqual({ folders: [specs, ui], placement: {} });
  });

  it('refuses a blank or too long name and an unknown parent', () => {
    const { f } = setup();
    refused(() => f.create('   '), 'bad_name', 'invalid_input');
    refused(() => f.create('x'.repeat(ARTIFACT_FOLDER_LIMITS.name + 1)), 'bad_name');
    expect(f.create('x'.repeat(ARTIFACT_FOLDER_LIMITS.name)).name).toHaveLength(ARTIFACT_FOLDER_LIMITS.name);
    refused(() => f.create('A', 'nope'), 'unknown_folder', 'not_found');
  });

  it('gives a name taken among siblings (without case) " 2", " 3" on create; other parents do not count', () => {
    const { f } = setup();
    const a = f.create('Specs');
    expect(f.create('specs').name).toBe('specs 2');
    expect(f.create('SPECS').name).toBe('SPECS 3');
    // In another folder the name is free.
    expect(f.create('Specs', a.id).name).toBe('Specs');
    // The suffix keeps the name within the limit.
    const long = 'y'.repeat(ARTIFACT_FOLDER_LIMITS.name);
    f.create(long);
    const second = f.create(long).name;
    expect(second).toHaveLength(ARTIFACT_FOLDER_LIMITS.name);
    expect(second.endsWith(' 2')).toBe(true);
  });

  it('renames, refuses a name taken among siblings, and allows a change of case on itself', () => {
    const { f } = setup();
    const a = f.create('Specs');
    const b = f.create('Drafts');
    expect(f.rename(a.id, ' Final specs ')).toMatchObject({ id: a.id, name: 'Final specs' });
    refused(() => f.rename(b.id, 'final SPECS'), 'name_taken', 'conflict');
    expect(f.rename(b.id, 'DRAFTS').name).toBe('DRAFTS');
    refused(() => f.rename('nope', 'x'), 'unknown_folder', 'not_found');
    refused(() => f.rename(a.id, ''), 'bad_name');
    expect(f.get(b.id)?.name).toBe('DRAFTS');
  });

  it('moves a folder, and back to the top', () => {
    const { f } = setup();
    const a = f.create('A');
    const b = f.create('B');
    expect(f.move(b.id, a.id)).toMatchObject({ id: b.id, parentId: a.id });
    const top = f.move(b.id, null);
    expect(top.parentId).toBeUndefined();
    expect(f.get(b.id)?.parentId).toBeUndefined();
  });

  it('refuses a move into itself or one of its descendants (a cycle)', () => {
    const { f } = setup();
    const [a, b, c] = chain(f, 3);
    refused(() => f.move(a!, a!), 'cycle', 'invalid_input');
    refused(() => f.move(a!, b!), 'cycle');
    refused(() => f.move(a!, c!), 'cycle');
    expect(f.get(a!)?.parentId).toBeUndefined();
  });

  it('refuses a move or a create past the depth limit', () => {
    const { f } = setup();
    const deep = chain(f, ARTIFACT_FOLDER_LIMITS.depth);
    refused(() => f.create('too deep', deep.at(-1)), 'too_deep', 'invalid_input');
    // A two-level subtree fits under depth 6, not under depth 7.
    const sub = chain(f, 2, 'S');
    expect(f.move(sub[0]!, deep[ARTIFACT_FOLDER_LIMITS.depth - 3]!).parentId).toBe(deep[ARTIFACT_FOLDER_LIMITS.depth - 3]);
    refused(() => f.move(sub[0]!, deep[ARTIFACT_FOLDER_LIMITS.depth - 2]!), 'too_deep');
  });

  it('refuses a move onto a name taken in the new parent', () => {
    const { f } = setup();
    const a = f.create('A');
    f.create('Notes', a.id);
    const notes = f.create('notes');
    refused(() => f.move(notes.id, a.id), 'name_taken', 'conflict');
  });

  it('holds at most 500 folders', () => {
    const { f, s } = setup();
    const insert = s.database.db.prepare('INSERT INTO artifact_folders (id, name, parent_id, created_at, updated_at) VALUES (?, ?, NULL, 1, 1)');
    s.database.transaction(() => {
      for (let i = 0; i < ARTIFACT_FOLDER_LIMITS.folders; i++) insert.run(`f${i}`, `F${i}`);
    });
    refused(() => f.create('One more'), 'too_many', 'invalid_input');
  });

  it('subtree lists a folder and every folder under it deepest first, and the artifacts placed anywhere in it', async () => {
    const { f, store, p } = setup();
    const top = f.create('Top');
    const mid = f.create('Mid', top.id);
    const low = f.create('Low', mid.id);
    const side = f.create('Side', top.id);
    const elsewhere = f.create('Elsewhere');
    const one = await store.create({ title: 'One', kind: 'doc' });
    const two = await store.create({ title: 'Two', kind: 'doc', location: 'repo', projectId: p.id });
    const out = await store.create({ title: 'Out', kind: 'doc' });
    f.place([one.id], low.id);
    f.place([two.id], top.id);
    f.place([out.id], elsewhere.id);
    const sub = f.subtree(top.id);
    expect(sub.folders.at(-1)).toBe(top.id);
    expect(sub.folders.indexOf(low.id)).toBeLessThan(sub.folders.indexOf(mid.id));
    expect([...sub.folders].sort()).toEqual([top.id, mid.id, low.id, side.id].sort());
    expect([...sub.artifacts].sort()).toEqual([one.id, two.id].sort());
    refused(() => f.subtree('nope'), 'unknown_folder', 'not_found');
  });

  it('deleteEmpty deletes the subtree deepest first, keeping every folder that still holds something', async () => {
    const { f, store } = setup();
    const top = f.create('Top');
    const mid = f.create('Mid', top.id);
    const low = f.create('Low', mid.id);
    const side = f.create('Side', top.id);
    const keep = await store.create({ title: 'Kept', kind: 'doc' });
    f.place([keep.id], low.id);
    // Low still holds an artifact: it, Mid and Top stay; Side goes.
    expect(f.deleteEmpty(top.id)).toBe(1);
    expect(f.get(side.id)).toBeUndefined();
    expect([f.get(top.id), f.get(mid.id), f.get(low.id)].every(Boolean)).toBe(true);
    // Once the artifact is gone (its placement cascades), the whole tree goes.
    await store.delete(keep.id);
    expect(f.deleteEmpty(top.id)).toBe(3);
    expect(f.list().folders).toEqual([]);
    refused(() => f.deleteEmpty(top.id), 'unknown_folder', 'not_found');
  });

  it('places and unplaces artifacts; an artifact sits in one folder at a time', async () => {
    const { f, store } = setup();
    const a = f.create('A');
    const b = f.create('B');
    const one = await store.create({ title: 'One', kind: 'design' });
    const two = await store.create({ title: 'Two', kind: 'doc' });
    f.place([one.id, two.id, one.id], a.id);
    expect(f.list().placement).toEqual({ [one.id]: a.id, [two.id]: a.id });
    f.place([one.id], b.id);
    expect(f.folderOf(one.id)).toBe(b.id);
    f.place([one.id], null);
    expect(f.folderOf(one.id)).toBeUndefined();
    expect(f.list().placement).toEqual({ [two.id]: a.id });
  });

  it('place refuses unknown artifacts and unknown folders, changing nothing', async () => {
    const { f, store } = setup();
    const a = f.create('A');
    const one = await store.create({ title: 'One', kind: 'doc' });
    refused(() => f.place([one.id, 'ghost'], a.id), 'unknown_artifact', 'invalid_input');
    refused(() => f.place([one.id], 'nope'), 'unknown_folder', 'not_found');
    expect(f.list().placement).toEqual({});
  });

  it('an artifact deleted from ArtifactStore drops its placement (cascade)', async () => {
    const { f, store } = setup();
    const a = f.create('A');
    const one = await store.create({ title: 'One', kind: 'doc' });
    const two = await store.create({ title: 'Two', kind: 'doc' });
    f.place([one.id, two.id], a.id);
    await store.delete(one.id);
    expect(f.list().placement).toEqual({ [two.id]: a.id });
  });

  it('an artifact renamed or moved to the repo keeps its folder, and artifact.json holds no folder', async () => {
    const { f, store, p, repo } = setup();
    const a = f.create('A');
    const art = await store.create({ title: 'Spec', kind: 'doc', content: '# Spec' });
    f.place([art.id], a.id);
    await store.rename(art.id, 'Spec v2');
    const moved = await store.move(art.id, { location: 'repo', projectId: p.id });
    expect(f.folderOf(art.id)).toBe(a.id);
    const json = readFileSync(join(repo, '.oide', 'artifacts', moved.slug, 'artifact.json'), 'utf8');
    expect(json).not.toMatch(/folder/i);
    expect(json).not.toContain(a.id);
  });
  it('ensurePath uses existing folders (without case), makes the missing ones, and names each path', async () => {
    const { f, store } = setup();
    const clients = f.create('Clients');
    expect(f.ensurePath(['clients', ' Acme '])).toMatchObject({ created: 1 });
    const acme = f.ensurePath(['CLIENTS', 'acme']);
    expect(acme.created).toBe(0);
    expect(f.get(acme.id)).toMatchObject({ name: 'Acme', parentId: clients.id });
    expect(f.pathOf(acme.id)).toEqual(['Clients', 'Acme']);
    expect(f.pathOf('nope')).toEqual([]);
    const art = await store.create({ title: 'Spec', kind: 'doc', content: '# Spec' });
    const top = await store.create({ title: 'Top', kind: 'doc', content: '# Top' });
    f.place([art.id], acme.id);
    expect(f.artifactPaths()).toEqual({ [art.id]: ['Clients', 'Acme'] });
    expect(f.artifactPaths()[top.id]).toBeUndefined();
  });

  it('ensurePath refuses a bad name, a path past the depth limit and the folder limit, making nothing', () => {
    const { f } = setup();
    refused(() => f.ensurePath([]), 'bad_name', 'invalid_input');
    refused(() => f.ensurePath(['A', '  ']), 'bad_name');
    refused(() => f.ensurePath(['A', 'x'.repeat(ARTIFACT_FOLDER_LIMITS.name + 1)]), 'bad_name');
    refused(() => f.ensurePath(Array.from({ length: ARTIFACT_FOLDER_LIMITS.depth + 1 }, (_, i) => `L${i}`)), 'too_deep');
    expect(f.list().folders).toEqual([]);
    expect(f.ensurePath(Array.from({ length: ARTIFACT_FOLDER_LIMITS.depth }, (_, i) => `L${i}`)).created).toBe(ARTIFACT_FOLDER_LIMITS.depth);
    for (let i = f.list().folders.length; i < ARTIFACT_FOLDER_LIMITS.folders - 1; i++) f.create(`F${i}`);
    refused(() => f.ensurePath(['New', 'Inner']), 'too_many');
    expect(f.list().folders).toHaveLength(ARTIFACT_FOLDER_LIMITS.folders - 1);
  });
});
