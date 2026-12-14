import { describe, expect, it } from 'vitest';
import type { ArtifactFolders } from '@oide/protocol';
import { applyMove, applyOrigin, dragLabel, isInternalDrag, movesOnto, originOf, parseDragItems, placeGroups, ARTIFACTS_MIME } from './dragMove';

// Clients › Acme, and Sprint 2 at the top. The doc is in Acme, the whiteboard in Clients, the design at the root.
const lib: ArtifactFolders = {
  folders: [
    { id: 'f-clients', name: 'Clients', createdAt: 1 },
    { id: 'f-acme', name: 'Acme', parentId: 'f-clients', createdAt: 2 },
    { id: 'f-s2', name: 'Sprint 2', createdAt: 3 },
  ],
  placement: { 'a-doc': 'f-acme', 'a-board': 'f-clients', 'a-lost': 'f-gone' },
};

describe('dragMove', () => {
  it('reads only a well-formed internal payload', () => {
    expect(parseDragItems(JSON.stringify({ artifacts: ['a'], folders: [] }))).toEqual({ artifacts: ['a'], folders: [] });
    expect(parseDragItems(JSON.stringify({ folders: ['f'] }))).toEqual({ artifacts: [], folders: ['f'] });
    expect(parseDragItems(JSON.stringify({ artifacts: [], folders: [] }))).toBeNull();
    expect(parseDragItems(JSON.stringify({ artifacts: [1] }))).toBeNull();
    expect(parseDragItems('not json')).toBeNull();
    expect(parseDragItems(undefined)).toBeNull();
    expect(isInternalDrag(['Files', ARTIFACTS_MIME])).toBe(true);
    expect(isInternalDrag(['Files'])).toBe(false);
  });

  it('accepts a move to another folder or the root, refuses one onto where it already is', () => {
    expect(movesOnto({ artifacts: ['a-design'], folders: [] }, 'f-s2', lib)).toEqual({ artifacts: ['a-design'], folders: [] });
    expect(movesOnto({ artifacts: ['a-doc'], folders: [] }, undefined, lib)).toEqual({ artifacts: ['a-doc'], folders: [] });
    expect(movesOnto({ artifacts: ['a-doc'], folders: [] }, 'f-acme', lib)).toBeNull();
    expect(movesOnto({ artifacts: ['a-design'], folders: [] }, undefined, lib)).toBeNull();
    // Placed in a folder that is gone: it is at the root.
    expect(movesOnto({ artifacts: ['a-lost'], folders: [] }, undefined, lib)).toBeNull();
    expect(movesOnto({ artifacts: [], folders: ['f-acme'] }, 'f-clients', lib)).toBeNull();
    expect(movesOnto({ artifacts: [], folders: ['f-s2'] }, undefined, lib)).toBeNull();
    // Several: only what is not already there moves.
    expect(movesOnto({ artifacts: ['a-doc', 'a-board'], folders: [] }, 'f-clients', lib)).toEqual({ artifacts: ['a-doc'], folders: [] });
    // An unknown folder takes nothing.
    expect(movesOnto({ artifacts: ['a-design'], folders: [] }, 'f-nope', lib)).toBeNull();
  });

  it('refuses a folder onto itself or one of its descendants', () => {
    expect(movesOnto({ artifacts: [], folders: ['f-clients'] }, 'f-clients', lib)).toBeNull();
    expect(movesOnto({ artifacts: [], folders: ['f-clients'] }, 'f-acme', lib)).toBeNull();
    expect(movesOnto({ artifacts: ['a-design'], folders: ['f-clients'] }, 'f-acme', lib)).toBeNull();
    expect(movesOnto({ artifacts: [], folders: ['f-clients'] }, 'f-s2', lib)).toEqual({ artifacts: [], folders: ['f-clients'] });
    expect(movesOnto({ artifacts: [], folders: ['f-acme'] }, undefined, lib)).toEqual({ artifacts: [], folders: ['f-acme'] });
  });

  it('applies a move at once and Undo puts everything back where it was', () => {
    const moves = { artifacts: ['a-doc', 'a-design'], folders: ['f-acme'] };
    const origin = originOf(moves, lib);
    expect(origin).toEqual({
      artifacts: [
        { id: 'a-doc', folderId: 'f-acme' },
        { id: 'a-design', folderId: undefined },
      ],
      folders: [{ id: 'f-acme', parentId: 'f-clients' }],
    });
    const moved = applyMove(lib, moves, 'f-s2');
    expect(moved.placement).toMatchObject({ 'a-doc': 'f-s2', 'a-design': 'f-s2' });
    expect(moved.folders.find((f) => f.id === 'f-acme')?.parentId).toBe('f-s2');
    const atRoot = applyMove(lib, moves, undefined);
    expect('a-doc' in atRoot.placement).toBe(false);
    expect('parentId' in atRoot.folders.find((f) => f.id === 'f-acme')!).toBe(false);

    const back = applyOrigin(moved, origin);
    expect(back.placement['a-doc']).toBe('f-acme');
    expect('a-design' in back.placement).toBe(false);
    expect(back.folders.find((f) => f.id === 'f-acme')?.parentId).toBe('f-clients');
    expect(placeGroups(origin)).toEqual([
      { ids: ['a-doc'], folderId: 'f-acme' },
      { ids: ['a-design'], folderId: null },
    ]);
  });

  it('labels the drag with the title, or the count', () => {
    expect(dragLabel(1, 'Checkout')).toBe('Checkout');
    expect(dragLabel(3, 'Checkout')).toBe('3 items');
  });
});
