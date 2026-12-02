import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { branchDiffKey, changedLinesKey, mergedInOnly, onlyBaseMergedIn, worktreeFingerprint } from '../src/index.js';
import { cleanup, commitAll, makeRepo, sh, write } from './helpers.js';

afterAll(cleanup);

const lines = (n: number, tag = '') => Array.from({ length: n }, (_, i) => `line ${i + 1}${tag}`).join('\n') + '\n';

/** A repo on main and a worktree on `feature` with one commit of its own; returns both and the verified tree. */
async function setup() {
  const repo = makeRepo({ 'a.txt': lines(40), 'b.txt': 'b\n' });
  const wt = join(repo, '..', 'wt');
  sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
  const a = lines(40).replace('line 2\n', 'line 2 changed by the branch\n');
  write(wt, 'a.txt', a);
  commitAll(wt, 'branch work');
  const verified = await worktreeFingerprint(wt);
  return { repo, wt, verified };
}

describe('onlyBaseMergedIn', () => {
  it('a clean merge of main that leaves the branch diff alone: true', async () => {
    const { repo, wt, verified } = await setup();
    // main changes another file, and the same file far away from the branch's hunk
    write(repo, 'b.txt', 'b from main\n');
    write(repo, 'a.txt', lines(40).replace('line 39\n', 'line 39 from main\n'));
    commitAll(repo, 'main moves on');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    const now = await worktreeFingerprint(wt);
    expect(now).not.toBe(verified);
    expect(await onlyBaseMergedIn(wt, { fromTree: verified, currentTree: now, base: 'main' })).toBe(true);
  });

  it('main changed lines next to the branch hunk: the diff against the merge base differs, false', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'a.txt', lines(40).replace('line 4\n', 'line 4 from main\n'));
    commitAll(repo, 'main touches the context');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    const now = await worktreeFingerprint(wt);
    expect(await onlyBaseMergedIn(wt, { fromTree: verified, currentTree: now, base: 'main' })).toBe(false);
  });

  it('a merge with a resolved conflict: false', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by main\n'));
    commitAll(repo, 'main conflicts');
    try {
      sh(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // conflict expected
    }
    write(wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by the branch\n'));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    const now = await worktreeFingerprint(wt);
    expect(await onlyBaseMergedIn(wt, { fromTree: verified, currentTree: now, base: 'main' })).toBe(false);
  });

  it('an edit inside the merge commit: false', async () => {
    const amended = await setup();
    write(amended.repo, 'b.txt', 'b from main\n');
    commitAll(amended.repo, 'main moves on');
    sh(amended.wt, 'merge', '-q', '--no-edit', 'main');
    write(amended.wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by the branch\n').replace('line 30\n', 'line 30 edited\n'));
    sh(amended.wt, 'commit', '-q', '-a', '--amend', '--no-edit');
    expect(await onlyBaseMergedIn(amended.wt, { fromTree: amended.verified, currentTree: await worktreeFingerprint(amended.wt), base: 'main' })).toBe(false);
  });

  it('an uncommitted edit after the merge: false', async () => {
    const dirty = await setup();
    write(dirty.repo, 'b.txt', 'b from main\n');
    commitAll(dirty.repo, 'main moves on');
    sh(dirty.wt, 'merge', '-q', '--no-edit', 'main');
    write(dirty.wt, 'c.txt', 'new\n');
    expect(await onlyBaseMergedIn(dirty.wt, { fromTree: dirty.verified, currentTree: await worktreeFingerprint(dirty.wt), base: 'main' })).toBe(false);
  });

  it('a commit of its own, no merge: false', async () => {
    const own = await setup();
    write(own.wt, 'c.txt', 'new\n');
    commitAll(own.wt, 'more work');
    expect(await onlyBaseMergedIn(own.wt, { fromTree: own.verified, currentTree: await worktreeFingerprint(own.wt), base: 'main' })).toBe(false);
  });

  it('another branch merged in, not main: false', async () => {
    const other = await setup();
    sh(other.repo, 'checkout', '-q', '-b', 'other');
    write(other.repo, 'b.txt', 'b from other\n');
    commitAll(other.repo, 'other work');
    sh(other.repo, 'checkout', '-q', 'main');
    sh(other.wt, 'merge', '-q', '--no-edit', 'other');
    expect(await onlyBaseMergedIn(other.wt, { fromTree: other.verified, currentTree: await worktreeFingerprint(other.wt), base: 'main' })).toBe(false);
  });

  it('refuses input it cannot trust', async () => {
    const { wt, verified } = await setup();
    expect(await onlyBaseMergedIn(wt, { fromTree: verified, currentTree: verified, base: '--output=x' })).toBe(false);
    expect(await onlyBaseMergedIn(wt, { fromTree: 'nope', currentTree: verified, base: 'main' })).toBe(false);
    // Not a merge commit at all.
    expect(await onlyBaseMergedIn(wt, { fromTree: verified, currentTree: verified, base: 'main' })).toBe(false);
  });
});

describe('mergedInOnly', () => {
  const head = (wt: string) => sh(wt, 'rev-parse', 'HEAD').trim();

  it('a clean merge of main: the merge commit, no conflicts', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'b.txt', 'b from main\n');
    commitAll(repo, 'main moves on');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toEqual({ commit: head(wt), merges: 1, conflicts: [] });
  });

  it('main changed lines next to the branch hunk: still merge-only (context is not the feature)', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'a.txt', lines(40).replace('line 4\n', 'line 4 from main\n'));
    commitAll(repo, 'main touches the context');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toMatchObject({ merges: 1, conflicts: [] });
  });

  it('a conflict resolved by keeping both sides (two rows added at the same place): merge-only, the file named', async () => {
    const repo = makeRepo({ 'docs/table.md': '| a |\n| b |\n' });
    const wt = join(repo, '..', 'wt-table');
    sh(repo, 'worktree', 'add', '-q', '-b', 'rows', wt, 'main');
    write(wt, 'docs/table.md', '| a |\n| b |\n| branch row |\n');
    commitAll(wt, 'a row');
    const verified = await worktreeFingerprint(wt);
    write(repo, 'docs/table.md', '| a |\n| b |\n| main row |\n');
    commitAll(repo, 'a row on main');
    try {
      sh(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // conflict expected
    }
    write(wt, 'docs/table.md', '| a |\n| b |\n| main row |\n| branch row |\n');
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toEqual({ commit: head(wt), merges: 1, conflicts: ['docs/table.md'] });
  });

  it('a conflict resolved by moving the branch row after main\'s: still merge-only (only the wording changes; checks and reviewer still run)', async () => {
    const repo = makeRepo({ 'docs/table.md': '| a |\n| b |\n' });
    const wt = join(repo, '..', 'wt-moved');
    sh(repo, 'worktree', 'add', '-q', '-b', 'moved', wt, 'main');
    write(wt, 'docs/table.md', '| a |\n| b |\n| branch row |\n');
    commitAll(wt, 'a row');
    const verified = await worktreeFingerprint(wt);
    write(repo, 'docs/table.md', '| a |\n| b |\n## Main section\n| main row |\n');
    commitAll(repo, 'a section on main');
    try {
      sh(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // conflict expected
    }
    // The branch's row now sits after main's section: changedLinesKey ignores where the lines sit.
    write(wt, 'docs/table.md', '| a |\n| b |\n## Main section\n| main row |\n| branch row |\n');
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toMatchObject({ merges: 1, conflicts: ['docs/table.md'] });
  });

  it('a conflict resolved by rewriting the branch line: the feature changed', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by main\n'));
    commitAll(repo, 'main conflicts');
    try {
      sh(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // conflict expected
    }
    write(wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by both\n'));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toBeUndefined();
  });

  it('two merges of main in a row: both counted, the latest named', async () => {
    const { repo, wt, verified } = await setup();
    write(repo, 'b.txt', 'b from main\n');
    commitAll(repo, 'main 1');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    write(repo, 'c.txt', 'c from main\n');
    commitAll(repo, 'main 2');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toEqual({ commit: head(wt), merges: 2, conflicts: [] });
  });

  it('a commit of its own after the merge, an edit in the merge, or uncommitted work: not merge-only', async () => {
    const own = await setup();
    write(own.repo, 'b.txt', 'b from main\n');
    commitAll(own.repo, 'main moves on');
    sh(own.wt, 'merge', '-q', '--no-edit', 'main');
    write(own.wt, 'c.txt', 'new\n');
    expect(await mergedInOnly(own.wt, { fromTree: own.verified, currentTree: await worktreeFingerprint(own.wt), base: 'main' })).toBeUndefined();
    commitAll(own.wt, 'more work');
    expect(await mergedInOnly(own.wt, { fromTree: own.verified, currentTree: await worktreeFingerprint(own.wt), base: 'main' })).toBeUndefined();

    const amended = await setup();
    write(amended.repo, 'b.txt', 'b from main\n');
    commitAll(amended.repo, 'main moves on');
    sh(amended.wt, 'merge', '-q', '--no-edit', 'main');
    write(amended.wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by the branch\n').replace('line 30\n', 'line 30 edited\n'));
    sh(amended.wt, 'commit', '-q', '-a', '--amend', '--no-edit');
    expect(await mergedInOnly(amended.wt, { fromTree: amended.verified, currentTree: await worktreeFingerprint(amended.wt), base: 'main' })).toBeUndefined();
  });

  it('another branch merged in, nothing merged, or input it cannot trust: undefined', async () => {
    const other = await setup();
    sh(other.repo, 'checkout', '-q', '-b', 'other');
    write(other.repo, 'b.txt', 'b from other\n');
    commitAll(other.repo, 'other work');
    sh(other.repo, 'checkout', '-q', 'main');
    sh(other.wt, 'merge', '-q', '--no-edit', 'other');
    expect(await mergedInOnly(other.wt, { fromTree: other.verified, currentTree: await worktreeFingerprint(other.wt), base: 'main' })).toBeUndefined();
    expect(await mergedInOnly(other.wt, { fromTree: other.verified, currentTree: other.verified, base: 'main' })).toBeUndefined();
    expect(await mergedInOnly(other.wt, { fromTree: other.verified, currentTree: await worktreeFingerprint(other.wt), base: '--output=x' })).toBeUndefined();
  });
});

describe('changedLinesKey', () => {
  it('ignores context, positions and blob ids, not the changed lines or files', () => {
    const a = 'diff --git a/x b/x\nindex 111..222 100644\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@ fn\n a\n-b\n+c\n';
    const b = 'diff --git a/x b/x\nindex 333..444 100644\n--- a/x\n+++ b/x\n@@ -10,3 +10,3 @@ other\n z\n-b\n+c\n';
    expect(changedLinesKey(a)).toBe(changedLinesKey(b));
    expect(changedLinesKey(a)).not.toBe(changedLinesKey(a.replace('+c', '+d')));
    expect(changedLinesKey(a)).not.toBe(changedLinesKey(a.replaceAll('/x', '/y')));
  });
});

describe('branchDiffKey', () => {
  it('ignores hunk line numbers and blob ids, not content', () => {
    const a = 'diff --git a/x b/x\nindex 111..222 100644\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@ fn\n a\n-b\n+c\n';
    const b = 'diff --git a/x b/x\nindex 333..444 100644\n--- a/x\n+++ b/x\n@@ -10,3 +10,3 @@ fn\n a\n-b\n+c\n';
    expect(branchDiffKey(a)).toBe(branchDiffKey(b));
    expect(branchDiffKey(a)).not.toBe(branchDiffKey(a.replace('+c', '+d')));
  });
});
