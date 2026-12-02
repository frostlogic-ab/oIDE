import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { commitsNotIn, folderSize, listAgentBranches, mergeBases, mergedAgentBranches, uncommittedCount } from '../src/leftovers.js';
import { GhCli, parsePrList } from '../src/gh.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

describe('agent branch helpers', () => {
  it('lists oide/* branches, which are merged, and the commits an unmerged one would lose', async () => {
    const repo = makeRepo();
    sh(repo, 'branch', 'oide/empty');
    sh(repo, 'branch', 'feature/not-ours');
    sh(repo, 'checkout', '-q', '-b', 'oide/work');
    write(repo, 'a.txt', 'a\n');
    commitAll(repo, 'First change');
    write(repo, 'b.txt', 'b\n');
    commitAll(repo, 'Second change');
    sh(repo, 'checkout', '-q', 'main');

    const branches = await listAgentBranches(repo);
    expect(branches.map((b) => b.branch)).toEqual(['oide/empty', 'oide/work']);
    expect(branches[1]!.sha).toBe(sh(repo, 'rev-parse', 'oide/work').trim());
    expect(branches[1]!.committedAt).toBeGreaterThan(0);

    const bases = await mergeBases(repo, 'main');
    expect(bases).toEqual(['refs/heads/main']);
    expect([...(await mergedAgentBranches(repo, bases))]).toEqual(['oide/empty']);

    const lost = await commitsNotIn(repo, 'oide/work', bases);
    expect(lost.count).toBe(2);
    expect(lost.commits.map((c) => c.subject)).toEqual(['Second change', 'First change']);
    expect((await commitsNotIn(repo, 'oide/work', bases, 1)).commits).toHaveLength(1);
    await expect(commitsNotIn(repo, '--all', bases)).rejects.toThrow(/Invalid branch/);
  });

  it('counts uncommitted files once each, renames included, and not ignored files', async () => {
    const repo = makeRepo({ 'README.md': '# x\n', 'old.txt': 'old\n', '.gitignore': 'build/\n' });
    expect(await uncommittedCount(repo)).toBe(0);
    sh(repo, 'mv', 'old.txt', 'new.txt');
    write(repo, 'untracked.txt', 'u\n');
    write(repo, 'build/out.js', 'x\n');
    expect(await uncommittedCount(repo)).toBe(2);
  });

  it('sizes a folder without following links, and stops at the cap', async () => {
    const dir = tempDir();
    write(dir, 'a.bin', Buffer.alloc(1000));
    write(dir, 'sub/b.bin', Buffer.alloc(500));
    const outside = tempDir();
    write(outside, 'big.bin', Buffer.alloc(100_000));
    try {
      symlinkSync(outside, join(dir, 'link'), 'junction');
    } catch {
      // No permission for links here: the walk is still checked without one.
    }
    mkdirSync(join(dir, 'empty'));
    expect(await folderSize(dir)).toEqual({ bytes: 1500, files: 2, capped: false });
    expect((await folderSize(dir, { maxEntries: 1 })).capped).toBe(true);
  });
});

describe('gh pr list', () => {
  it('parses rows, marks drafts and leaves out rows in another shape', () => {
    const json = JSON.stringify([
      { number: 7, state: 'OPEN', isDraft: true, url: 'https://github.com/a/b/pull/7', headRefName: 'oide/x', headRefOid: 'abc' },
      { number: 5, state: 'MERGED', isDraft: false, headRefName: 'oide/y' },
      { number: 'nope', state: 'OPEN', headRefName: 'oide/z' },
    ]);
    expect(parsePrList(json)).toEqual([
      { number: 7, state: 'draft', url: 'https://github.com/a/b/pull/7', headRefName: 'oide/x', headRefOid: 'abc' },
      { number: 5, state: 'merged', headRefName: 'oide/y' },
    ]);
    expect(parsePrList('{}')).toBeUndefined();
    expect(parsePrList('not json')).toBeUndefined();
  });

  it('asks gh once per state and reports gh being unavailable or failing', async () => {
    const calls: string[][] = [];
    const ok = new GhCli({
      run: async (args) => {
        calls.push(args);
        if (args[0] === 'pr') return { stdout: '[]', stderr: '', code: 0 };
        return { stdout: '', stderr: '', code: 0 };
      },
    });
    expect(await ok.prList('/r', { state: 'open' })).toEqual({ prs: [] });
    expect(calls.find((c) => c[0] === 'pr')).toEqual(['pr', 'list', '--state', 'open', '--limit', '300', '--json', 'number,state,url,isDraft,headRefName,headRefOid']);
    const off = new GhCli({ run: async () => ({ stdout: '', stderr: 'not found', code: 1 }) });
    expect(await off.prList('/r', { state: 'open' })).toEqual({ unavailable: true });
    const failing = new GhCli({ run: async (args) => (args[0] === 'pr' ? { stdout: '', stderr: 'HTTP 502', code: 1 } : { stdout: '', stderr: '', code: 0 }) });
    expect(await failing.prList('/r', { state: 'merged' })).toEqual({ error: 'HTTP 502' });
  });
});
