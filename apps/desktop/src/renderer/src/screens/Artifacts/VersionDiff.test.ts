import { describe, expect, it } from 'vitest';
import { startingCodeLayout } from './model';
import { diffStats, nextChange } from './VersionDiff';

const change = (o: [number, number], m: [number, number]) => ({ originalStartLineNumber: o[0], originalEndLineNumber: o[1], modifiedStartLineNumber: m[0], modifiedEndLineNumber: m[1] });

describe('VersionDiff helpers', () => {
  it('counts added and removed lines and the changes (a pure insertion or deletion has an empty side)', () => {
    // Line 2 replaced by two lines; 3 lines inserted after line 10; line 20 deleted.
    expect(diffStats([change([2, 2], [2, 3]), change([10, 0], [11, 13]), change([20, 20], [21, 0])])).toEqual({ additions: 5, deletions: 2, changes: 3 });
    expect(diffStats([])).toEqual({ additions: 0, deletions: 0, changes: 0 });
  });

  it('steps through the changes, wrapping at either end; none without changes', () => {
    expect(nextChange(null, 3, 1)).toBe(0);
    expect(nextChange(null, 3, -1)).toBe(2);
    expect(nextChange(2, 3, 1)).toBe(0);
    expect(nextChange(0, 3, -1)).toBe(2);
    expect(nextChange(1, 3, 1)).toBe(2);
    expect(nextChange(null, 0, 1)).toBeNull();
  });

  it('starts in one column on a phone and beside the Agent panel, and in two where there is room', () => {
    expect(startingCodeLayout({ phone: true, panelOpen: false })).toBe('inline');
    expect(startingCodeLayout({ phone: true, panelOpen: true })).toBe('inline');
    expect(startingCodeLayout({ phone: false, panelOpen: true })).toBe('inline');
    expect(startingCodeLayout({ phone: false, panelOpen: false })).toBe('side');
  });
});
