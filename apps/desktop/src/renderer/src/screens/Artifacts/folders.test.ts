import { describe, expect, it } from 'vitest';
import { ArtifactFolder, ArtifactMeta } from '@oide/protocol';
import { artifactCount, artifactsIn, childrenOf, contentsPhrase, countIn, folderDeleteLabel, folderDeleteText, folderLabel, folderTree, isDescendant, pathOf, repoRemovalNote, subtreeOf } from './folders';
import { filterArtifacts } from './model';

const folder = (id: string, name: string, parentId?: string) => ArtifactFolder.parse({ id, name, parentId, createdAt: 1 });
const meta = (id: string, kind: ArtifactMeta['kind'], projectId?: string) =>
  ArtifactMeta.parse({ id, slug: id, title: id, kind, projectId, location: 'repo', version: 1, entry: 'x', createdAt: 1, updatedAt: 1 });

// Clients › Acme › Q1, Clients › Beta, and Sprint 2 / Sprint 10 at the top.
const folders = [
  folder('f-clients', 'Clients'),
  folder('f-acme', 'Acme', 'f-clients'),
  folder('f-q1', 'Q1', 'f-acme'),
  folder('f-beta', 'beta', 'f-clients'),
  folder('f-s10', 'Sprint 10'),
  folder('f-s2', 'Sprint 2'),
];
const list = [meta('d1', 'design', 'oide'), meta('d2', 'doc', 'oide'), meta('d3', 'design', 'billing'), meta('d4', 'doc'), meta('d5', 'design', 'oide')];
const placement = { d1: 'f-acme', d2: 'f-q1', d3: 'f-clients', d4: 'f-s2' };

describe('childrenOf', () => {
  it('lists the top folders, sorted by name with numbers in order and without case', () => {
    expect(childrenOf(folders).map((f) => f.name)).toEqual(['Clients', 'Sprint 2', 'Sprint 10']);
    expect(childrenOf(folders, null).map((f) => f.id)).toEqual(['f-clients', 'f-s2', 'f-s10']);
  });

  it('lists the subfolders of a folder, and none for a leaf or an unknown id', () => {
    expect(childrenOf(folders, 'f-clients').map((f) => f.name)).toEqual(['Acme', 'beta']);
    expect(childrenOf(folders, 'f-q1')).toEqual([]);
    expect(childrenOf(folders, 'nope')).toEqual([]);
  });
});

describe('pathOf and folderLabel', () => {
  it('goes from the top down to the folder', () => {
    expect(pathOf(folders, 'f-q1').map((f) => f.name)).toEqual(['Clients', 'Acme', 'Q1']);
    expect(pathOf(folders, 'f-s2').map((f) => f.name)).toEqual(['Sprint 2']);
    expect(folderLabel(folders, 'f-q1')).toBe('Clients › Acme › Q1');
  });

  it('is empty for the root and for a folder that is gone', () => {
    expect(pathOf(folders, undefined)).toEqual([]);
    expect(pathOf(folders, 'gone')).toEqual([]);
    expect(folderLabel(folders, undefined)).toBe('');
  });

  it('stops on a cycle instead of looping', () => {
    const loop = [folder('x', 'X', 'y'), folder('y', 'Y', 'x')];
    expect(pathOf(loop, 'x').map((f) => f.id)).toEqual(['y', 'x']);
  });
});

describe('isDescendant', () => {
  it('is true for a folder anywhere below, false for itself, a parent or a sibling', () => {
    expect(isDescendant(folders, 'f-q1', 'f-clients')).toBe(true);
    expect(isDescendant(folders, 'f-acme', 'f-clients')).toBe(true);
    expect(isDescendant(folders, 'f-clients', 'f-clients')).toBe(false);
    expect(isDescendant(folders, 'f-clients', 'f-q1')).toBe(false);
    expect(isDescendant(folders, 'f-beta', 'f-acme')).toBe(false);
    expect(isDescendant(folders, 'gone', 'f-clients')).toBe(false);
  });
});

describe('countIn', () => {
  it('counts the artifacts in the folder and every folder below it', () => {
    expect(countIn('f-clients', placement, list, folders)).toBe(3);
    expect(countIn('f-acme', placement, list, folders)).toBe(2);
    expect(countIn('f-q1', placement, list, folders)).toBe(1);
    expect(countIn('f-beta', placement, list, folders)).toBe(0);
    expect(countIn('f-s2', placement, list, folders)).toBe(1);
  });

  it('follows the filters: only the visible artifacts count', () => {
    const designs = filterArtifacts(list, { kind: 'design', project: 'all', query: '' });
    expect(countIn('f-clients', placement, designs, folders)).toBe(2);
    const oide = filterArtifacts(list, { kind: 'all', project: 'oide', query: '' });
    expect(countIn('f-clients', placement, oide, folders)).toBe(2);
    expect(countIn('f-s2', placement, oide, folders)).toBe(0);
  });

  it('without the tree, counts only the folder itself', () => {
    expect(countIn('f-clients', placement, list)).toBe(1);
  });

  it('says 1 artifact, 2 artifacts', () => {
    expect(artifactCount(1)).toBe('1 artifact');
    expect(artifactCount(0)).toBe('0 artifacts');
    expect(artifactCount(2)).toBe('2 artifacts');
  });
});

describe('artifactsIn', () => {
  it('lists the artifacts placed directly in a folder, or at the root', () => {
    expect(artifactsIn('f-acme', list, placement).map((a) => a.id)).toEqual(['d1']);
    expect(artifactsIn('f-clients', list, placement).map((a) => a.id)).toEqual(['d3']);
    expect(artifactsIn(undefined, list, placement).map((a) => a.id)).toEqual(['d5']);
  });

  it('with the folders, an artifact placed in a folder that is gone is at the root', () => {
    const stale = { ...placement, d5: 'gone' };
    expect(artifactsIn(null, list, stale).map((a) => a.id)).toEqual([]);
    expect(artifactsIn(null, list, stale, folders).map((a) => a.id)).toEqual(['d5']);
  });
});

describe('Move to folder… and Delete folder… helpers', () => {
  const f = (id: string, name: string, parentId?: string) => ArtifactFolder.parse({ id, name, createdAt: 1, ...(parentId ? { parentId } : {}) });
  const tree = [f('s10', 'Sprint 10'), f('c', 'Clients'), f('a', 'Acme', 'c'), f('q', 'Q3', 'a'), f('s2', 'Sprint 2')];

  it('folderTree lists parents before children, siblings by name, and a search keeps the parents of a match', () => {
    expect(folderTree(tree).map((r) => `${r.depth}:${r.folder.name}`)).toEqual(['0:Clients', '1:Acme', '2:Q3', '0:Sprint 2', '0:Sprint 10']);
    expect(folderTree(tree, ' Q ').map((r) => r.folder.name)).toEqual(['Clients', 'Acme', 'Q3']);
    expect(folderTree(tree, 'zzz')).toEqual([]);
  });

  it('subtreeOf is the folder and every folder below it', () => {
    expect([...subtreeOf(tree, 'c')].sort()).toEqual(['a', 'c', 'q']);
    expect([...subtreeOf(tree, 's2')]).toEqual(['s2']);
  });

  it('Delete folder… says what is deleted with it, in every project, and that it cannot be undone', () => {
    expect(contentsPhrase(3, 2)).toBe('3 artifacts and 2 folders');
    expect(folderDeleteText(3, 2)).toBe('This deletes 3 artifacts and 2 folders in it, in every project. This cannot be undone.');
    expect(folderDeleteText(1, 0)).toBe('This deletes 1 artifact in it, in every project. This cannot be undone.');
    expect(folderDeleteText(0, 1)).toBe('This deletes 1 folder in it. This cannot be undone.');
    expect(folderDeleteText(0, 0)).toBeUndefined();
    expect(repoRemovalNote(0)).toBeUndefined();
    expect(repoRemovalNote(1)).toBe('1 is in a repository: its removal waits in Source Control until you commit it.');
    expect(repoRemovalNote(2)).toBe('2 are in a repository: their removal waits in Source Control until you commit it.');
    expect(folderDeleteLabel(3)).toBe('Delete folder and 3 artifacts');
    expect(folderDeleteLabel(1)).toBe('Delete folder and 1 artifact');
    expect(folderDeleteLabel(0)).toBe('Delete folder');
  });
});
