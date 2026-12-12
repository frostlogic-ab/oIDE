import { describe, expect, it, vi } from 'vitest';
import { make, useObserverClock } from './testing.js';

useObserverClock();

describe('files', () => {
  it('quick open: one event per run of keystrokes, with the last result count bucketed', async () => {
    const { o, events } = make();
    for (const n of [120, 40, 3])
      o.command(
        'files.findByName',
        { roots: ['C:\\acme'], query: 'sec' },
        { results: Array.from({ length: n }, () => ({})), total: 900, stale: false },
      );
    expect(events).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([
      { name: 'file_search_used', props: { kind: 'name', results: '2-5', queries: 3 } },
    ]);
  });

  it('content search: counted when the final batch arrives; cancelled searches are not', async () => {
    const { o, events } = make();
    o.command(
      'files.searchContent',
      { searchId: 's1', roots: ['C:\\acme'], query: 'TODO', isRegex: true },
      { ok: true },
    );
    o.emitted('files.searchResults', { searchId: 's1', files: [], done: false, truncated: false });
    o.emitted('files.searchResults', {
      searchId: 's1',
      files: [],
      done: true,
      truncated: false,
      stats: { files: 4, matches: 17, ms: 30, engine: 'git-grep' },
    });
    o.command('files.searchContent', { searchId: 's2', roots: ['C:\\acme'], query: 'x' }, { ok: true });
    o.emitted('files.searchResults', {
      searchId: 's2',
      files: [],
      done: true,
      truncated: false,
      cancelled: true,
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(events).toEqual([
      {
        name: 'file_search_used',
        props: { kind: 'content', results: '6-20', queries: 1, regex: true, engine: 'git-grep' },
      },
    ]);
  });

  it('replace: files replaced, bucketed', () => {
    const { o, events } = make();
    o.command(
      'files.replace',
      { isRegex: false },
      { results: [{ status: 'replaced' }, { status: 'replaced' }, { status: 'stale' }] },
    );
    expect(events).toEqual([
      { name: 'file_search_used', props: { kind: 'replace', results: '2-5', queries: 1, regex: false } },
    ]);
  });

  it('file_managed: the action only, never a path or name', () => {
    const { o, events } = make();
    o.command('files.create', { root: '/p', path: 'src/secret-plan.ts', kind: 'file' }, { ok: true });
    o.command('files.create', { root: '/p', path: 'docs', kind: 'dir' }, { ok: true });
    o.command('files.rename', { root: '/p', from: 'a.ts', to: 'b.ts' }, { ok: true });
    o.command('files.copy', { fromRoot: '/p', from: 'a.ts', toRoot: '/p', toDir: '', move: false }, { path: 'a copy.ts' });
    o.command('files.copy', { fromRoot: '/p', from: 'a.ts', toRoot: '/wt', toDir: 'src', move: true }, { path: 'src/a.ts' });
    o.command('files.delete', { root: '/p', path: 'b.ts' }, { ok: true });
    expect(events).toEqual([
      { name: 'file_managed', props: { action: 'create_file' } },
      { name: 'file_managed', props: { action: 'create_folder' } },
      { name: 'file_managed', props: { action: 'rename' } },
      { name: 'file_managed', props: { action: 'copy', crossCheckout: false } },
      { name: 'file_managed', props: { action: 'move', crossCheckout: true } },
      { name: 'file_managed', props: { action: 'delete' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret-plan|a\.ts|src/);
  });

  it('file_changes_discarded buckets the files and says main or worktree, never the paths or root', () => {
    const { o, events } = make();
    o.command('files.discardChanges', { root: 'C:/secret/repo', paths: ['secret/plan.md'] }, { reverted: 1, against: 'head' });
    o.command('files.discardChanges', { root: 'C:/secret/wt', paths: ['a.ts', 'b.ts', 'c.ts'] }, { reverted: 3, against: 'branch' });
    expect(events).toEqual([
      { name: 'file_changes_discarded', props: { files: '1', checkout: 'main' } },
      { name: 'file_changes_discarded', props: { files: '2-5', checkout: 'worktree' } },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/secret|plan|repo/);
  });
});
