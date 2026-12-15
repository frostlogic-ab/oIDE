import { describe, expect, it } from 'vitest';
import {
  artifactKey,
  clear,
  deletePlan,
  deleteResult,
  emptySelection,
  firstNames,
  folderKey,
  inView,
  itemsOf,
  primaryAfter,
  range,
  selectAll,
  selectOnly,
  selectionSummary,
  toggle,
  visibleKeys,
} from './selection';

// The grid's order: two folder tiles, then four cards.
const order = [folderKey('f1'), folderKey('f2'), artifactKey('a1'), artifactKey('a2'), artifactKey('a3'), artifactKey('a4')];

describe('selection (screen-artifacts.md › Folders › Selecting several)', () => {
  it('a plain click picks one item and sets the anchor', () => {
    const s = selectOnly(emptySelection('root'), 'a:a2');
    expect(s).toEqual({ keys: ['a:a2'], anchor: 'a:a2', view: 'root' });
  });

  it('Ctrl/Cmd-click toggles an item in and out, from what is shown selected', () => {
    let s = toggle(emptySelection(), 'a:a3', ['a:a1']);
    expect(s.keys).toEqual(['a:a1', 'a:a3']);
    expect(s.anchor).toBe('a:a3');
    s = toggle(s, 'f:f1');
    expect(s.keys).toEqual(['a:a1', 'a:a3', 'f:f1']);
    s = toggle(s, 'a:a1');
    expect(s.keys).toEqual(['a:a3', 'f:f1']);
    expect(s.anchor).toBe('a:a1');
  });

  it('Shift-click selects the range from the anchor in the visible order, either way, and keeps the anchor', () => {
    let s = selectOnly(emptySelection(), 'a:a1');
    s = range(s, 'a:a3', order);
    expect(s.keys).toEqual(['a:a1', 'a:a2', 'a:a3']);
    expect(s.anchor).toBe('a:a1');
    // A second Shift-click re-ranges from the same anchor, backwards over the folders.
    s = range(s, 'f:f2', order);
    expect(s.keys).toEqual(['f:f2', 'a:a1']);
    // Ctrl+Shift adds the range to what is picked.
    s = range(selectOnly(s, 'a:a4'), 'a:a3', order, true, ['f:f1', 'a:a4']);
    expect(s.keys).toEqual(['f:f1', 'a:a3', 'a:a4']);
  });

  it('a range without a shown anchor starts at the clicked item; an item not shown changes nothing', () => {
    const s = range({ keys: ['a:gone'], anchor: 'a:gone', view: '' }, 'a:a2', order);
    expect(s.keys).toEqual(['a:a2']);
    expect(s.anchor).toBe('a:a2');
    const same = selectOnly(emptySelection(), 'a:a1');
    expect(range(same, 'a:elsewhere', order)).toBe(same);
  });

  it('Ctrl/Cmd+A selects everything shown', () => {
    const s = selectAll(emptySelection(), order);
    expect(s.keys).toEqual(order);
    expect(s.anchor).toBe('f:f1');
    expect(selectAll(emptySelection(), []).keys).toEqual([]);
  });

  it('Esc clears; another folder, kind, project or search clears too', () => {
    const s = selectAll(emptySelection('root|all'), order);
    expect(clear(s)).toEqual({ keys: [], anchor: null, view: 'root|all' });
    expect(inView(s, 'root|all')).toBe(s);
    expect(inView(s, 'root|design')).toEqual(emptySelection('root|design'));
  });

  it('keeps the picked keys that are still shown, in the grid order', () => {
    expect(visibleKeys(['a:a3', 'a:gone', 'f:f1'], order)).toEqual(['f:f1', 'a:a3']);
  });

  it('splits keys into what a drag or a move carries', () => {
    expect(itemsOf(['f:f1', 'a:a1', 'a:a2'])).toEqual({ artifacts: ['a1', 'a2'], folders: ['f1'] });
  });

  it('the detail pane follows the clicked artifact, else keeps the current one while picked', () => {
    expect(primaryAfter(['a:a1', 'a:a2'], 'a:a2', 'a1')).toBe('a2');
    expect(primaryAfter(['a:a1', 'f:f1'], 'f:f1', 'a1')).toBe('a1');
    expect(primaryAfter(['a:a3', 'f:f1'], 'a:a1', 'a1')).toBe('a3');
    expect(primaryAfter(['f:f1'], 'a:a1', 'a1')).toBeUndefined();
  });

  it('summarises the selection', () => {
    expect(selectionSummary({ artifacts: ['1', '2', '3', '4'], folders: ['f'] })).toBe('4 artifacts, 1 folder selected');
    expect(selectionSummary({ artifacts: ['1'], folders: [] })).toBe('1 artifact selected');
    expect(selectionSummary({ artifacts: [], folders: ['f', 'g'] })).toBe('2 folders selected');
  });

  it('names the first ten, then how many more', () => {
    const names = Array.from({ length: 13 }, (_, i) => `n${i}`);
    expect(firstNames(names)).toEqual({ shown: names.slice(0, 10), more: 3 });
    expect(firstNames(['a'])).toEqual({ shown: ['a'], more: 0 });
  });

  it('a bulk delete skips busy artifacts and says which', () => {
    const arts = [
      { id: 'a1', title: 'One' },
      { id: 'a2', title: 'Two' },
    ];
    const plan = deletePlan({ artifacts: ['a1', 'a2', 'gone'], folders: ['f1'] }, (id) => arts.find((a) => a.id === id), (a) => a.id === 'a2');
    expect(plan).toEqual({ artifacts: [arts[0]], skipped: [arts[1]], folders: ['f1'] });
    expect(deleteResult(['One', 'f'], ['Two'])).toBe('Deleted 2 items. Skipped Two: an agent is working on it.');
    expect(deleteResult(['One'], [])).toBe('Deleted One.');
    expect(deleteResult([], ['Two', 'Three'])).toBe('Nothing was deleted. Skipped Two, Three: agents are working on them.');
  });
});
