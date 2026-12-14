import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArtifactWriteConflict } from '@oide/mcp-server';
import { ArtifactStore, openStore } from '@oide/store';
import { mcpArtifacts } from './core.js';

function setup() {
  const s = openStore(':memory:');
  const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id) });
  const backend = mcpArtifacts(store, () => true, { agentTitle: (id) => (id === 'agent-2' ? 'Tidy the copy' : undefined) });
  return { store, backend };
}

describe('mcpArtifacts: agent whole writes from the version they saw', () => {
  it('passes the seen version to the store and names who wrote since', async () => {
    const { store, backend } = setup();
    const a = await store.create({ title: 'Pricing', kind: 'doc', content: '# v1\n' });
    const ctx = { agentId: 'agent-1' };
    await store.save(a.id, '# person\n', { author: 'user' });
    const byUser = await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 1 }).catch((e: unknown) => e);
    expect(byUser).toBeInstanceOf(ArtifactWriteConflict);
    expect((byUser as Error).message).toBe('Pricing changed since you read it (v2, by the user). Read it again with artifacts_read, then write. Nothing was written.');
    expect((await backend.write(ctx, a.id, '# agent\n', undefined, { baseVersion: 2 })).version).toBe(3);
    await store.write(a.id, '# other agent\n', 'agent-2');
    const byAgent = await backend.writeFiles!(ctx, a.id, { content: '# agent again\n', baseVersion: 3 }).catch((e: unknown) => e);
    expect((byAgent as Error).message).toMatch(/^Pricing changed since you read it \(v4, by agent "Tidy the copy"\)/);
    expect((await store.read(a.id)).content).toBe('# other agent\n');
  });
});

describe('mcpArtifacts: board_update links designs (kanban-boards.md › Designs)', () => {
  it("links a design of the agent's project; refuses a doc, an unknown id and another project's design with a reason", async () => {
    const s = openStore(':memory:');
    const p1 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p1-')), { name: 'p1', trusted: true });
    const p2 = s.projects.open(mkdtempSync(join(tmpdir(), 'oide-p2-')), { name: 'p2', trusted: true });
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-art-')), projectPath: (id) => s.projects.pathOf(id), trusted: (id) => s.projects.get(id)?.trusted === true });
    const changes: string[][] = [];
    const backend = mcpArtifacts(store, () => true, { onBoardChange: (ops) => void changes.push(ops.map((o) => o.op)) });
    const board = await store.create({ title: 'Backlog', kind: 'board', projectId: p1.id });
    const cardId = (await store.updateBoard(board.id, [{ op: 'add_card', title: 'Build login' }], { author: 'user' })).results[0]!.cardId!;
    const html = '<!doctype html><html><body>Login</body></html>';
    const design = await store.create({ title: 'Login', kind: 'design', projectId: p1.id, location: 'repo', content: html });
    const doc = await store.create({ title: 'Spec', kind: 'doc', projectId: p1.id });
    const theirs = await store.create({ title: 'Theirs', kind: 'design', projectId: p2.id, content: html });
    const ctx = { agentId: 'agent-1', projectId: p1.id };
    const link = (artifactId: string) => backend.updateBoard!(ctx, board.id, [{ op: 'link_artifact', cardId, artifactId }]);
    await link(design.id);
    expect((await store.readBoard(board.id)).board.cards[0]!.designs).toEqual([design.id]);
    await expect(link(doc.id)).rejects.toThrow(/Spec is a doc: a card links only designs and whiteboards/);
    await expect(link('nope')).rejects.toThrow(/No design with id nope/);
    await expect(link(theirs.id)).rejects.toThrow(/not available to this board/);
    expect(changes).toEqual([['link_artifact']]);
  });
});

describe('mcpArtifacts: folders for agents (ADR 0053, amendment 2026-12-14)', () => {
  function folderSetup(parentOf: Record<string, string> = {}, ownOf: Record<string, string> = {}) {
    const s = openStore(':memory:');
    const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-core-fold-')), projectPath: (id) => s.projects.pathOf(id) });
    const filed: Array<[string, number]> = [];
    const backend = mcpArtifacts(store, () => true, {
      folders: s.artifactFolders,
      parentArtifactOf: (id) => parentOf[id],
      artifactOf: (id) => ownOf[id],
      onAgentFiled: (how, made) => void filed.push([how, made]),
    });
    return { store, folders: s.artifactFolders, backend, filed };
  }

  it('lists folder paths, files a new artifact into a path (made where missing) or its parent artifact\'s folder', async () => {
    const parentOf: Record<string, string> = {};
    const { store, folders, backend, filed } = folderSetup(parentOf);
    const board = await store.create({ title: 'Backlog', kind: 'board' });
    const acme = folders.ensurePath(['Clients', 'Acme']).id;
    folders.place([board.id], acme);
    expect((await backend.list({ agentId: 'a' }, {})).find((m) => m.id === board.id)?.folder).toEqual(['Clients', 'Acme']);
    const named = await backend.create({ agentId: 'a' }, { title: 'Spec', kind: 'doc', content: '# Spec', folder: { path: ['clients', 'Beta'] } });
    expect(named.folder).toEqual(['Clients', 'Beta']);
    parentOf.b = board.id;
    const inherited = await backend.create({ agentId: 'b' }, { title: 'Notes', kind: 'doc', content: '# Notes', folder: { sameAs: board.id } });
    expect(folders.folderOf(inherited.id)).toBe(acme);
    expect(backend.parentArtifactOf!({ agentId: 'b' })).toBe(board.id);
    const root = await backend.create({ agentId: 'a' }, { title: 'Top', kind: 'doc', content: '# Top', folder: { path: [] } });
    expect(root.folder).toBeUndefined();
    expect(folders.folderOf(root.id)).toBeUndefined();
    expect(filed).toEqual([['named', 1], ['inherited', 0]]);
  });

  it('a folder the store refuses creates nothing, and an artifact agent still creates none (ADR 0017)', async () => {
    const { store, folders, backend } = folderSetup({}, { art: 'own' });
    for (let i = 0; i < 500; i++) folders.create(`F${i}`);
    const before = (await store.list({})).length;
    await expect(backend.create({ agentId: 'a' }, { title: 'Spec', kind: 'doc', content: '# Spec', folder: { path: ['New'] } })).rejects.toThrow(/Nothing was created/);
    await expect(backend.create({ agentId: 'art' }, { title: 'Spec', kind: 'doc', content: '# Spec' })).rejects.toThrow(/cannot create others/);
    expect((await store.list({})).length).toBe(before);
  });
});
