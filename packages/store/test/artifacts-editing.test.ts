import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ArtifactError,
  ArtifactStore,
  MAX_TITLE_LENGTH,
  openStore,
  type ArtifactChange,
} from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup() {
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
  });
  return { s, repo, appData, p, store, events };
}

describe('ArtifactStore editing (rename, delete, conflicts, change events)', () => {
  it('renames: new title in artifact.json and the index, same folder, id and version', async () => {
    const { store, repo, p, events } = setup();
    const a = await store.create({ title: 'Main window', kind: 'design', projectId: p.id, location: 'repo' });
    await store.save(a.id, '<p>v2</p>');
    const before = store.dirOf(a.id);

    const renamed = await store.rename(a.id, '  Main   window  v2 ');
    expect(renamed).toMatchObject({ id: a.id, slug: 'main-window', title: 'Main window v2', version: 2 });
    expect(renamed.updatedAt).toBeGreaterThan(a.updatedAt);
    expect(store.dirOf(a.id)).toBe(before);
    expect(existsSync(join(repo, '.oide', 'artifacts', 'main-window', 'index.html'))).toBe(true);
    expect(JSON.parse(readFileSync(join(before, 'artifact.json'), 'utf8')).title).toBe('Main window v2');
    expect((await store.list()).map((x) => x.title)).toEqual(['Main window v2']);
    // A rename is not a version: history and content are untouched.
    expect((await store.versions(a.id)).map((v) => v.version)).toEqual([2, 1]);
    expect((await store.read(a.id)).content).toBe('<p>v2</p>');
    expect(events.at(-1)).toEqual({ id: a.id, change: 'renamed', version: 2 });

    // Same title: no write, no event.
    const n = events.length;
    expect((await store.rename(a.id, 'Main window v2')).title).toBe('Main window v2');
    expect(events.length).toBe(n);
  });

  it('refuses empty, too long and unknown renames', async () => {
    const { store } = setup();
    const a = await store.create({ title: 'Notes', kind: 'doc' });
    await expect(store.rename(a.id, '   ')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.rename(a.id, 'x'.repeat(MAX_TITLE_LENGTH + 1))).rejects.toBeInstanceOf(ArtifactError);
    await expect(store.rename('nope', 'Title')).rejects.toThrow(/Unknown artifact/);
    expect((await store.read(a.id)).meta.title).toBe('Notes');
  });

  it('save with baseVersion refuses when someone saved in between (code conflict)', async () => {
    const { store, events } = setup();
    const a = await store.create({ title: 'Webhook retry design', kind: 'doc', content: '# v1\n' });
    // The editor opened v1; an agent writes v2.
    await store.write(a.id, '# agent v2\n', 'agent-7');
    expect(events.at(-1)).toEqual({ id: a.id, change: 'saved', version: 2, author: 'agent:agent-7' });

    const err = await store.save(a.id, '# mine\n', { baseVersion: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect(err).toMatchObject({ code: 'conflict' });
    expect((err as Error).message).toMatch(/now v2.*from v1/);
    expect((await store.read(a.id)).content).toContain('agent v2');
    expect((await store.versions(a.id)).length).toBe(2);

    // Keep mine: save on top of the version you have seen.
    const mine = await store.save(a.id, '# mine\n', {
      baseVersion: 2,
      author: 'user',
      note: 'Edited by you over v2',
    });
    expect(mine.version).toBe(3);
    expect(await store.readVersion(a.id, 2)).toContain('agent v2');
    expect(events.at(-1)).toEqual({ id: a.id, change: 'saved', version: 3, author: 'user' });
  });

  it('concurrent saves from the same base: one wins, the other gets a conflict', async () => {
    const { store } = setup();
    const a = await store.create({ title: 'Board', kind: 'whiteboard' });
    const results = await Promise.allSettled([
      store.save(a.id, '{"elements":[1]}', { baseVersion: 1 }),
      store.save(a.id, '{"elements":[2]}', { baseVersion: 1 }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await store.read(a.id)).meta.version).toBe(2);
  });

  it('agent writes with seenVersion: refused when someone else wrote since, not for its own versions', async () => {
    const { store } = setup();
    const a = await store.create({ title: 'Webhook retry design', kind: 'doc', content: '# v1\n' });
    // agent-7 read v1, the person saves v2.
    await store.save(a.id, '# person v2\n', { author: 'user' });
    const err = await store.write(a.id, '# agent\n', 'agent-7', { seenVersion: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ArtifactError);
    expect(err).toMatchObject({ code: 'conflict', newer: { title: 'Webhook retry design', version: 2, author: 'user' } });
    expect((await store.read(a.id)).content).toBe('# person v2\n');
    // Read again: the write goes on as v3; its own v3 then needs no new read, by save or by files.
    expect((await store.write(a.id, '# agent v3\n', 'agent-7', { seenVersion: 2 })).version).toBe(3);
    expect((await store.writeFilesForAgent(a.id, { files: [{ path: 'doc.md', encoding: 'utf8', data: '# agent v4\n' }], seenVersion: 2 }, 'agent-7')).version).toBe(4);
    // Another agent's version counts as someone else's.
    await store.write(a.id, '# other v5\n', 'agent-8');
    const other = await store.writeFilesForAgent(a.id, { files: [{ path: 'doc.md', encoding: 'utf8', data: '# agent\n' }], seenVersion: 4 }, 'agent-7').catch((e: unknown) => e);
    expect(other).toMatchObject({ code: 'conflict', newer: { version: 5, author: 'agent:agent-8' } });
    expect((await store.read(a.id)).meta.version).toBe(5);
  });

  it('agent writes from the same seen version, at once: the check runs under the lock, one wins, one gets a conflict', async () => {
    const { store } = setup();
    const a = await store.create({ title: 'Notes', kind: 'doc', content: '# v1\n' });
    const results = await Promise.allSettled([
      store.write(a.id, '# from agent-1\n', 'agent-1', { seenVersion: 1 }),
      store.writeFilesForAgent(a.id, { files: [{ path: 'doc.md', encoding: 'utf8', data: '# from agent-2\n' }], seenVersion: 1 }, 'agent-2'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')!.reason as ArtifactError;
    expect(lost).toBeInstanceOf(ArtifactError);
    expect(lost.code).toBe('conflict');
    expect(lost.newer?.version).toBe(2);
    expect((await store.read(a.id)).meta.version).toBe(2);
    expect(await store.versions(a.id)).toHaveLength(2);
  });

  it('delete removes the folder, the index row and the uses, and emits deleted', async () => {
    const { store, s, appData, events } = setup();
    const a = await store.create({ title: 'Scratch', kind: 'doc' });
    await store.backend().read(a.id, 'agent-1');
    expect(store.uses(a.id)).toHaveLength(1);
    expect(await store.delete(a.id)).toBe(true);
    expect(readdirSync(join(appData, 'artifacts'))).toEqual([]);
    expect(store.uses(a.id)).toEqual([]);
    expect(s.database.db.prepare('SELECT COUNT(*) AS n FROM artifacts').get()).toMatchObject({ n: 0 });
    expect(events.at(-1)).toEqual({ id: a.id, change: 'deleted' });
    expect(await store.delete(a.id)).toBe(false);
  });

  it('create reports created with the author', async () => {
    const { store, events } = setup();
    const a = await store.createForAgent({ title: 'Plan', kind: 'doc' }, 'agent-2');
    expect(events.at(-1)).toEqual({ id: a.id, change: 'created', version: 1, author: 'agent:agent-2' });
  });
});

describe('ArtifactStore design rules (artifacts.md › Design rules)', () => {
  const withRulesFile = (repo: string) => {
    mkdirSync(join(repo, 'docs', 'wiki', 'pages'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'wiki', 'pages', 'design-system.md'), '# Design system\n\nAccent #7AA2F7.\n');
  };

  it('round-trips a project file and a doc through artifact.json and a rescan, and clears back to the default', async () => {
    const { store, s, repo, p, events } = setup();
    withRulesFile(repo);
    const design = await store.create({ title: 'Settings page', kind: 'design', projectId: p.id, location: 'repo' });
    const rules = { source: 'project_file', path: 'docs/wiki/pages/design-system.md' } as const;
    const set = await store.setDesignRules(design.id, rules);
    expect(set.designRules).toEqual(rules);
    expect(set.version).toBe(design.version); // not a version
    expect(events.at(-1)).toEqual({ id: design.id, change: 'settings', version: design.version });
    const onDisk = () => JSON.parse(readFileSync(join(store.dirOf(design.id), 'artifact.json'), 'utf8')) as { designRules?: unknown };
    expect(onDisk().designRules).toEqual(rules);

    // Survives a new version and a rescan from disk (a fresh index, like a teammate's clone).
    await store.save(design.id, '<p>v2</p>');
    s.database.db.prepare('DELETE FROM artifacts').run();
    await store.rescan([{ id: p.id, path: repo }]);
    expect((await store.read(design.id)).meta.designRules).toEqual(rules);

    // A doc artifact, then None, then back to the project's default (nothing stored).
    const doc = await store.create({ title: 'Style guide', kind: 'doc', projectId: p.id, location: 'repo' });
    expect((await store.setDesignRules(design.id, { source: 'artifact', artifactId: doc.id })).designRules).toEqual({ source: 'artifact', artifactId: doc.id });
    expect((await store.setDesignRules(design.id, { source: 'none' })).designRules).toEqual({ source: 'none' });
    expect(onDisk().designRules).toEqual({ source: 'none' });
    const cleared = await store.setDesignRules(design.id, undefined);
    expect(cleared.designRules).toBeUndefined();
    expect('designRules' in onDisk()).toBe(false);
  });

  it('refuses a path outside the project, through .., absolute, a missing file or a link out of it', async () => {
    const { store, repo, p } = setup();
    withRulesFile(repo);
    const design = await store.create({ title: 'Home', kind: 'design', projectId: p.id, location: 'repo' });
    const outside = tempDir('oide-outside-');
    writeFileSync(join(outside, 'secrets.md'), 'not yours');
    for (const path of ['../outside.md', 'docs/../../x.md', '/etc/passwd', 'C:/Windows/win.ini', join(outside, 'secrets.md'), 'docs/missing.md', '.git/config', 'docs']) {
      await expect(store.setDesignRules(design.id, { source: 'project_file', path }), path).rejects.toMatchObject({ code: 'invalid_input' });
    }
    // A link inside the project that leads out of it.
    symlinkSync(outside, join(repo, 'linked'), 'junction');
    await expect(store.setDesignRules(design.id, { source: 'project_file', path: 'linked/secrets.md' })).rejects.toThrow(/outside the project/);
    expect((await store.read(design.id)).meta.designRules).toBeUndefined();
  });

  it('only designs have rules; a doc source must be a doc; a design without a project cannot follow a project file', async () => {
    const { store, p, repo } = setup();
    withRulesFile(repo);
    const doc = await store.create({ title: 'Notes', kind: 'doc', projectId: p.id, location: 'repo' });
    await expect(store.setDesignRules(doc.id, { source: 'none' })).rejects.toMatchObject({ code: 'invalid_input' });
    const design = await store.create({ title: 'Loose', kind: 'design' });
    const other = await store.create({ title: 'Other design', kind: 'design' });
    await expect(store.setDesignRules(design.id, { source: 'artifact', artifactId: other.id })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.setDesignRules(design.id, { source: 'artifact', artifactId: 'gone' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.setDesignRules(design.id, { source: 'project_file', path: 'docs/wiki/pages/design-system.md' })).rejects.toThrow(/no project/);
    // An app-data design may follow any doc.
    const local = await store.create({ title: 'Local guide', kind: 'doc' });
    expect((await store.setDesignRules(design.id, { source: 'artifact', artifactId: local.id })).designRules).toEqual({ source: 'artifact', artifactId: local.id });
  });

  it("a repo design follows only a doc in its own project's repository (teammates get it through git)", async () => {
    const { store, s, p } = setup();
    const repoDesign = await store.create({ title: 'Shared', kind: 'design', projectId: p.id, location: 'repo' });
    const appDataDoc = await store.create({ title: 'Only here', kind: 'doc', projectId: p.id });
    await expect(store.setDesignRules(repoDesign.id, { source: 'artifact', artifactId: appDataDoc.id })).rejects.toThrow(/same repository/);
    const other = s.projects.open(tempDir('oide-repo-other-'), { name: 'other' });
    const otherDoc = await store.create({ title: 'Other repo', kind: 'doc', projectId: other.id, location: 'repo' });
    await expect(store.setDesignRules(repoDesign.id, { source: 'artifact', artifactId: otherDoc.id })).rejects.toThrow(/same repository/);
    const repoDoc = await store.create({ title: 'Guide', kind: 'doc', projectId: p.id, location: 'repo' });
    expect((await store.setDesignRules(repoDesign.id, { source: 'artifact', artifactId: repoDoc.id })).designRules).toEqual({ source: 'artifact', artifactId: repoDoc.id });
  });

  it('drops a design-rules value on disk that is not valid instead of hiding the artifact', async () => {
    const { store, s, repo, p } = setup();
    const design = await store.create({ title: 'Cloned', kind: 'design', projectId: p.id, location: 'repo' });
    const file = join(store.dirOf(design.id), 'artifact.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), designRules: { source: 'project_file', path: '../../etc/passwd' } }));
    s.database.db.prepare('DELETE FROM artifacts').run();
    await store.rescan([{ id: p.id, path: repo }]);
    const meta = (await store.read(design.id)).meta;
    expect(meta.title).toBe('Cloned');
    expect(meta.designRules).toBeUndefined();
  });
});

describe('ArtifactStore research records (ADR 0056, research.md)', () => {
  it('keeps the research marker through save, writeFiles, rename, move, restore and a rescan; refuses it on another kind', async () => {
    const { store, s, repo, p } = setup();
    const research = { question: 'Should we add SSO?', from: 'board-1' };
    const rec = await store.create({ title: 'Research: Should we add SSO?', kind: 'doc', projectId: p.id, content: '# Research\n', research });
    expect(rec.research).toEqual(research);
    const onDisk = () => JSON.parse(readFileSync(join(store.dirOf(rec.id), 'artifact.json'), 'utf8')) as { research?: unknown };
    expect(onDisk().research).toEqual(research);

    await store.save(rec.id, '# Research\n\nv2\n');
    await store.writeFiles(rec.id, { files: [{ path: 'sources.md', encoding: 'utf8', data: '[S1] https://example.com\n' }], author: 'user' });
    expect((await store.rename(rec.id, 'SSO research')).research).toEqual(research);
    expect((await store.restore(rec.id, 1)).research).toEqual(research);
    const moved = await store.move(rec.id, { location: 'repo' });
    expect(moved.research).toEqual(research);
    expect(onDisk().research).toEqual(research);

    // A fresh index from disk (a teammate's clone).
    s.database.db.prepare('DELETE FROM artifacts').run();
    await store.rescan([{ id: p.id, path: repo }]);
    expect((await store.read(rec.id)).meta).toMatchObject({ title: 'SSO research', research });

    await expect(store.create({ title: 'Research design', kind: 'design', research: { question: 'q' } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.create({ title: 'Research board', kind: 'board', research: { question: 'q' } })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(store.create({ title: 'Empty', kind: 'doc', research: { question: '' } })).rejects.toMatchObject({ code: 'invalid_input' });
    // A plain doc has none.
    expect((await store.create({ title: 'Notes', kind: 'doc' })).research).toBeUndefined();
  });

  it('an agent cannot mark what it creates as a research record', async () => {
    const { store } = setup();
    const made = await store.createForAgent({ title: 'Fake', kind: 'doc', content: '# Fake', research: { question: 'q' } } as Parameters<ArtifactStore['createForAgent']>[0], 'agt-1');
    expect(made.research).toBeUndefined();
    expect(JSON.parse(readFileSync(join(store.dirOf(made.id), 'artifact.json'), 'utf8')).research).toBeUndefined();
  });
});
