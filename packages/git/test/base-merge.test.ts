import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { baseMergedInFiles, branchDiffKey, changedLinesKey, matchResolution, mergedInOnly, onlyBaseMergedIn, parseConflicts, resolvedBaseMerge, worktreeFingerprint } from '../src/index.js';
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

describe('baseMergedInFiles', () => {
  it('a clean merge: the files the branch changed and the files main changed since the verified merge base', async () => {
    const { repo, wt, verified } = await setup();
    write(wt, 'src/new.ts', 'export const x = 1;\n');
    commitAll(wt, 'branch adds a file');
    const verified2 = await worktreeFingerprint(wt);
    write(repo, 'b.txt', 'b from main\n');
    write(repo, 'lib/main.ts', 'export const y = 2;\n');
    commitAll(repo, 'main moves on');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    const now = await worktreeFingerprint(wt);
    const files = await baseMergedInFiles(wt, { fromTree: verified2, currentTree: now, base: 'main' });
    expect(files && { branch: [...files.branch].sort(), base: [...files.base].sort() }).toEqual({ branch: ['a.txt', 'src/new.ts'], base: ['b.txt', 'lib/main.ts'] });
    // Not a clean merge from the verified tree (the branch's own commit came after it): undefined.
    expect(await baseMergedInFiles(wt, { fromTree: verified, currentTree: now, base: 'main' })).toBeUndefined();
  });
});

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

  it('a conflict resolved by moving the branch line into another function: the feature changed', async () => {
    const code = (aBody: string, bBody: string, extra = '') => `function a() {\n  one();\n${aBody}}\n${extra}\nfunction b() {\n  two();\n${bBody}}\n`;
    const repo = makeRepo({ 'code.js': code('', '') });
    const wt = join(repo, '..', 'wt-fn');
    sh(repo, 'worktree', 'add', '-q', '-b', 'fn', wt, 'main');
    write(wt, 'code.js', code('  foo();\n', ''));
    commitAll(wt, 'call foo in a');
    const verified = await worktreeFingerprint(wt);
    write(repo, 'code.js', code('  bar();\n', ''));
    commitAll(repo, 'call bar in a');
    try {
      sh(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // conflict expected
    }
    // The resolution keeps main's call in a and moves the branch's call into b.
    write(wt, 'code.js', code('  bar();\n', '  foo();\n'));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await mergedInOnly(wt, { fromTree: verified, currentTree: await worktreeFingerprint(wt), base: 'main' })).toBeUndefined();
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

  it('uncommitted work or a commit of its own after the merge: not merge-only', async () => {
    const own = await setup();
    write(own.repo, 'b.txt', 'b from main\n');
    commitAll(own.repo, 'main moves on');
    sh(own.wt, 'merge', '-q', '--no-edit', 'main');
    write(own.wt, 'c.txt', 'new\n');
    expect(await mergedInOnly(own.wt, { fromTree: own.verified, currentTree: await worktreeFingerprint(own.wt), base: 'main' })).toBeUndefined();
    commitAll(own.wt, 'more work');
    expect(await mergedInOnly(own.wt, { fromTree: own.verified, currentTree: await worktreeFingerprint(own.wt), base: 'main' })).toBeUndefined();
  });

  it('an edit in the merge: not merge-only', async () => {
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
  it('ignores context, positions and blob ids, not the changed lines, files or the function they sit in', () => {
    const a = 'diff --git a/x b/x\nindex 111..222 100644\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@ fn\n a\n-b\n+c\n';
    const b = 'diff --git a/x b/x\nindex 333..444 100644\n--- a/x\n+++ b/x\n@@ -10,3 +10,3 @@ fn\n z\n-b\n+c\n';
    expect(changedLinesKey(a)).toBe(changedLinesKey(b));
    expect(changedLinesKey(a)).not.toBe(changedLinesKey(b.replace('@@ fn', '@@ other')));
    expect(changedLinesKey(a)).not.toBe(changedLinesKey(a.replace('+c', '+d')));
    expect(changedLinesKey(a)).not.toBe(changedLinesKey(a.replaceAll('/x', '/y')));
  });
});

/** The verified worktree on `feature`, a docs table where both sides add a row, and main merged in with a conflict. */
async function conflictedDocsMerge() {
  const table = '# Pages\n\n| Page | What |\n| --- | --- |\n| a | first |\n\nMore text.\n';
  const repo = makeRepo({ 'docs.md': table, 'a.txt': lines(40) });
  const wt = join(repo, '..', 'wt');
  sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt, 'main');
  write(wt, 'docs.md', table.replace('| a | first |\n', '| a | first |\n| b | from the branch |\n'));
  write(wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by the branch\n'));
  const reviewed = commitAll(wt, 'branch work');
  write(repo, 'docs.md', table.replace('| a | first |\n', '| a | first |\n| c | from main |\n'));
  write(repo, 'a.txt', lines(40).replace('line 39\n', 'line 39 from main\n'));
  commitAll(repo, 'main moves on');
  try {
    sh(wt, 'merge', '-q', '--no-edit', 'main');
  } catch {
    // conflict expected
  }
  return { repo, wt, reviewed, table };
}

/** Keep both rows, as a person would. */
const bothRows = (table: string) => table.replace('| a | first |\n', '| a | first |\n| b | from the branch |\n| c | from main |\n');

describe('resolvedBaseMerge', () => {
  it('a main merge with one conflicted docs row, both sides kept: the resolution, with both sides', async () => {
    const { wt, reviewed, table } = await conflictedDocsMerge();
    write(wt, 'docs.md', bothRows(table));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    const head = sh(wt, 'rev-parse', 'HEAD').trim();
    const r = await resolvedBaseMerge(wt, { reviewed, current: head, base: 'main' });
    expect(r).toBeDefined();
    expect(r!.reviewedCommit).toBe(reviewed);
    expect(r!.head).toBe(head);
    expect(r!.files).toEqual([{ path: 'docs.md', hunks: [{ line: 6, ours: '| b | from the branch |\n', ancestor: '', theirs: '| c | from main |\n', result: '| b | from the branch |\n| c | from main |\n' }] }]);
    // The worktree fingerprint (a tree) names the same work.
    expect(await resolvedBaseMerge(wt, { reviewed, current: await worktreeFingerprint(wt), base: 'main' })).toEqual(r);
  });

  it('the builder also changed a line outside the conflict: undefined (a full review)', async () => {
    const { wt, reviewed, table } = await conflictedDocsMerge();
    write(wt, 'docs.md', bothRows(table).replace('More text.', 'More text, edited in the merge.'));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await resolvedBaseMerge(wt, { reviewed, current: sh(wt, 'rev-parse', 'HEAD').trim(), base: 'main' })).toBeUndefined();
  });

  it('the builder also changed a file without a conflict: undefined', async () => {
    const { wt, reviewed, table } = await conflictedDocsMerge();
    write(wt, 'docs.md', bothRows(table));
    write(wt, 'a.txt', lines(40).replace('line 2\n', 'line 2 changed by the branch\n').replace('line 20\n', 'line 20 sneaked in\n'));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    expect(await resolvedBaseMerge(wt, { reviewed, current: sh(wt, 'rev-parse', 'HEAD').trim(), base: 'main' })).toBeUndefined();
  });

  it('a new file in the merge commit: undefined', async () => {
    const added = await conflictedDocsMerge();
    write(added.wt, 'docs.md', bothRows(added.table));
    write(added.wt, 'new.txt', 'new\n');
    sh(added.wt, 'add', '-A');
    sh(added.wt, 'commit', '-q', '--no-edit');
    expect(await resolvedBaseMerge(added.wt, { reviewed: added.reviewed, current: sh(added.wt, 'rev-parse', 'HEAD').trim(), base: 'main' })).toBeUndefined();
  });

  it('uncommitted work, or work other than the reviewed one: undefined', async () => {
    const dirty = await conflictedDocsMerge();
    write(dirty.wt, 'docs.md', bothRows(dirty.table));
    sh(dirty.wt, 'add', '-A');
    sh(dirty.wt, 'commit', '-q', '--no-edit');
    write(dirty.wt, 'a.txt', 'dirty\n');
    expect(await resolvedBaseMerge(dirty.wt, { reviewed: dirty.reviewed, current: await worktreeFingerprint(dirty.wt), base: 'main' })).toBeUndefined();
    // Reviewed at another commit (the first one): the merge's first parent is not the reviewed work.
    const init = sh(dirty.wt, 'rev-list', '--max-parents=0', 'HEAD').trim();
    expect(await resolvedBaseMerge(dirty.wt, { reviewed: init, current: sh(dirty.wt, 'rev-parse', 'HEAD').trim(), base: 'main' })).toBeUndefined();
  });

  it('a clean merge of main: undefined (onlyBaseMergedIn keeps that review)', async () => {
    const { repo, wt } = await setup();
    const reviewed = sh(wt, 'rev-parse', 'HEAD').trim();
    write(repo, 'b.txt', 'b from main\n');
    commitAll(repo, 'main moves on');
    sh(wt, 'merge', '-q', '--no-edit', 'main');
    expect(await resolvedBaseMerge(wt, { reviewed, current: sh(wt, 'rev-parse', 'HEAD').trim(), base: 'main' })).toBeUndefined();
  });

  it('refuses input it cannot trust', async () => {
    const { wt, reviewed, table } = await conflictedDocsMerge();
    write(wt, 'docs.md', bothRows(table));
    sh(wt, 'add', '-A');
    sh(wt, 'commit', '-q', '--no-edit');
    const head = sh(wt, 'rev-parse', 'HEAD').trim();
    expect(await resolvedBaseMerge(wt, { reviewed, current: head, base: '--output=x' })).toBeUndefined();
    expect(await resolvedBaseMerge(wt, { reviewed: 'HEAD~1', current: head, base: 'main' })).toBeUndefined();
  });
});

describe('matchResolution', () => {
  const merged = 'a\n<<<<<<< ours\nb1\n||||||| base\nb\n=======\nb2\n>>>>>>> theirs\nc\nd\n<<<<<<< ours\ne1\n=======\ne2\n>>>>>>> theirs\nf\n';

  it('finds each resolution between the lines git merged on its own', () => {
    expect(matchResolution(merged, 'a\nb1\nb2\nc\nd\ne2\nf\n')).toEqual([
      { line: 2, ours: 'b1\n', ancestor: 'b\n', theirs: 'b2\n', result: 'b1\nb2\n' },
      { line: 6, ours: 'e1\n', theirs: 'e2\n', result: 'e2\n' },
    ]);
    // A resolution may drop both sides.
    expect(matchResolution(merged, 'a\nc\nd\nf\n')?.map((h) => h.result)).toEqual(['', '']);
  });

  it('an edit to a line git merged on its own: undefined', () => {
    expect(matchResolution(merged, 'a\nb1\nc\nD\ne1\nf\n')).toBeUndefined();
    expect(matchResolution(merged, 'A\nb1\nc\nd\ne1\nf\n')).toBeUndefined();
    expect(matchResolution(merged, 'a\nb1\nc\nd\ne1\nf\ng\n')).toBeUndefined();
    expect(matchResolution(merged, 'a\nb1\nd\ne1\nf\n')).toBeUndefined();
  });

  it('no conflict markers, or markers that do not nest: undefined', () => {
    expect(matchResolution('a\nb\n', 'a\nb\n')).toBeUndefined();
    expect(matchResolution('a\n<<<<<<< ours\nb\n', 'a\nb\n')).toBeUndefined();
    expect(parseConflicts('a\n=======\nb\n')).toBeUndefined();
  });

  it('keeps CRLF line endings', () => {
    expect(matchResolution('a\r\n<<<<<<< ours\r\nb1\r\n=======\r\nb2\r\n>>>>>>> theirs\r\nc\r\n', 'a\r\nb1\r\nb2\r\nc\r\n')).toEqual([{ line: 2, ours: 'b1\r\n', theirs: 'b2\r\n', result: 'b1\r\nb2\r\n' }]);
    expect(matchResolution('a\r\n<<<<<<< ours\r\nb1\r\n=======\r\nb2\r\n>>>>>>> theirs\r\nc\r\n', 'a\nb1\nc\n')).toBeUndefined();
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
