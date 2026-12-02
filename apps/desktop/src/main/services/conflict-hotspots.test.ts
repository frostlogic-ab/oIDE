import { describe, expect, it } from 'vitest';
import { CONFLICT_FILES_KEY, conflictHotspots, noteConflictFiles, storedHotspots, type ConflictFileRow } from './conflict-hotspots.js';
import { buildUsageStats } from './usage-stats.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2, 12);

function kv() {
  const m = new Map<string, unknown>();
  return { get: <T,>(k: string) => m.get(k) as T | undefined, set: (k: string, v: unknown) => void m.set(k, v), m };
}

describe('conflict hotspots', () => {
  it('counts files per project over the last 30 days, most first, with how many oIDE kept both', () => {
    const store = kv();
    noteConflictFiles(store, 'p1', ['docs/index.md', 'CHANGELOG.md'], true, NOW - 40 * DAY);
    noteConflictFiles(store, 'p1', ['docs/index.md'], true, NOW - 3 * DAY);
    noteConflictFiles(store, 'p1', ['docs/index.md', 'src/a.ts'], false, NOW - 2 * DAY);
    noteConflictFiles(store, 'p2', ['docs/index.md', 'docs/index.md'], false, NOW - DAY);
    // Rows older than the window are dropped when the next conflict is noted.
    expect((store.m.get(CONFLICT_FILES_KEY) as ConflictFileRow[]).some((r) => r.at < NOW - 31 * DAY)).toBe(false);
    const list = storedHotspots(store, NOW, [{ id: 'p1', name: 'One' }]);
    expect(list).toEqual([
      { path: 'docs/index.md', projectId: 'p1', project: 'One', count: 2, keptBoth: 1, lastAt: NOW - 2 * DAY },
      { path: 'docs/index.md', count: 1, keptBoth: 0, lastAt: NOW - DAY },
      { path: 'src/a.ts', projectId: 'p1', project: 'One', count: 1, keptBoth: 0, lastAt: NOW - 2 * DAY },
    ]);
  });

  it('keeps at most 10, ignores rows that are not rows, and nothing for no files', () => {
    const rows: ConflictFileRow[] = Array.from({ length: 15 }, (_, i) => ({ p: 'p', f: `f${i}.md`, at: NOW - i }));
    expect(conflictHotspots(rows, 0, [])).toHaveLength(10);
    const store = kv();
    store.set(CONFLICT_FILES_KEY, [{ p: 1 }, 'x', { p: 'p', f: 'a', at: NOW }]);
    noteConflictFiles(store, 'p', [], false, NOW);
    expect(storedHotspots(store, NOW, [])).toEqual([{ path: 'a', count: 1, keptBoth: 0, lastAt: NOW }]);
  });

  it('usage stats carry the hotspots, and leave them out when there are none', () => {
    const base = { range: '7d' as const, now: NOW, offsetMs: 0, usage: [], sessions: [], subagents: 0, projects: [] };
    expect(buildUsageStats(base).conflictHotspots).toBeUndefined();
    const stats = buildUsageStats({ ...base, conflictHotspots: [{ path: 'a.md', count: 2, keptBoth: 2, lastAt: NOW }] });
    expect(stats.conflictHotspots).toEqual([{ path: 'a.md', count: 2, keptBoth: 2, lastAt: NOW }]);
  });
});
