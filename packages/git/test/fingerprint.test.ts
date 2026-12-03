import { readFileSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { worktreeFingerprint } from '../src/index.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

/** The real index as it is on disk, read without running git (a status call may refresh it). */
function indexFile(repo: string) {
  const p = join(repo, '.git', 'index');
  return { bytes: readFileSync(p).toString('hex'), mtime: statSync(p).mtimeMs };
}

describe('worktreeFingerprint', () => {
  it('is a tree id and stays put while nothing changes', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    const fp = await worktreeFingerprint(repo);
    expect(fp).toMatch(/^[0-9a-f]{40,64}$/);
    expect(await worktreeFingerprint(repo)).toBe(fp);
    expect(fp).toBe(sh(repo, 'rev-parse', 'HEAD^{tree}').trim());
  });

  it('changes on an uncommitted edit of a tracked file, and back when it is reverted', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    const clean = await worktreeFingerprint(repo);
    write(repo, 'a.txt', 'two\n');
    const edited = await worktreeFingerprint(repo);
    expect(edited).not.toBe(clean);
    write(repo, 'a.txt', 'one\n');
    expect(await worktreeFingerprint(repo)).toBe(clean);
  });

  it('changes when an untracked file appears or changes, and when a file is deleted', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n', 'b.txt': 'b\n' });
    const clean = await worktreeFingerprint(repo);
    write(repo, 'new/file.txt', 'x\n');
    const withNew = await worktreeFingerprint(repo);
    expect(withNew).not.toBe(clean);
    write(repo, 'new/file.txt', 'y\n');
    expect(await worktreeFingerprint(repo)).not.toBe(withNew);
    write(repo, 'new/file.txt', 'x\n');
    expect(await worktreeFingerprint(repo)).toBe(withNew);
    sh(repo, 'rm', '-q', '-f', 'b.txt');
    expect(await worktreeFingerprint(repo)).not.toBe(withNew);
  });

  it('is not changed by an ignored file', async () => {
    const repo = makeRepo({ '.gitignore': 'dist/\n*.log\n', 'a.txt': 'one\n' });
    const clean = await worktreeFingerprint(repo);
    write(repo, 'dist/bundle.js', 'x\n');
    write(repo, 'debug.log', 'noise\n');
    expect(await worktreeFingerprint(repo)).toBe(clean);
    // ...but a non-ignored file next to them still counts.
    write(repo, 'src/x.ts', 'x\n');
    expect(await worktreeFingerprint(repo)).not.toBe(clean);
  });

  it('gives the same fingerprint before and after committing the same content', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');
    write(repo, 'added.txt', 'new\n');
    const before = await worktreeFingerprint(repo);
    commitAll(repo, 'work');
    const after = await worktreeFingerprint(repo);
    expect(after).toBe(before);
    expect(after).toBe(sh(repo, 'rev-parse', 'HEAD^{tree}').trim());
  });

  it('sees a same-size edit made in the same second as the index was written (racy git)', async () => {
    // Git trusts an entry's cached stat only when the file is older than the index; an entry as new
    // as the index is "racy" and re-hashed. Pin the file and the index to the same whole second T
    // so the outcome does not depend on how fast the test runs. ctime cannot be set, so it is
    // switched off as a stat signal; mtime, size and inode then match the cached entry exactly.
    const repo = makeRepo({ 'a.txt': 'one\n' });
    sh(repo, 'config', 'core.trustctime', 'false');
    const t = Math.floor(Date.now() / 1000) - 100;
    utimesSync(join(repo, 'a.txt'), t, t);
    sh(repo, 'update-index', '--refresh'); // the index now caches a.txt with mtime T
    const clean = sh(repo, 'rev-parse', 'HEAD^{tree}').trim();
    write(repo, 'a.txt', 'two\n'); // same size
    utimesSync(join(repo, 'a.txt'), t, t);
    // The index "was written" in that same second. No `git status` before the fingerprint: writing
    // the index would smudge the racy entry (cached size 0) and hide the bug.
    utimesSync(join(repo, '.git', 'index'), t, t);
    const fp = await worktreeFingerprint(repo);
    expect(fp).not.toBe(clean);
    commitAll(repo, 'work');
    expect(fp).toBe(sh(repo, 'rev-parse', 'HEAD^{tree}').trim());
  });

  it('leaves the real index, the staging area and the files alone', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');
    write(repo, 'untracked.txt', 'u\n');
    // Make the real index not match the tree, with a staged file, so any write to it would show.
    write(repo, 'staged.txt', 's\n');
    sh(repo, 'add', 'staged.txt');
    const statusBefore = sh(repo, 'status', '--porcelain');
    expect(statusBefore).toMatch(/\?\? untracked.txt/);
    // `git status` itself may refresh the index, so read the file only after that settled.
    const before = indexFile(repo);
    await worktreeFingerprint(repo);
    await worktreeFingerprint(repo);
    expect(indexFile(repo)).toEqual(before);
    expect(sh(repo, 'status', '--porcelain')).toBe(statusBefore);
    expect(sh(repo, 'diff', '--cached', '--name-only').trim()).toBe('staged.txt');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('two\n');
  });

  it('leaves no temporary index behind in the repository', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    await worktreeFingerprint(repo);
    expect(sh(repo, 'status', '--porcelain')).toBe('');
    expect(sh(repo, 'ls-files', '--others').trim()).toBe('');
  });

  it('works in a repo that has no commit and no index yet', async () => {
    const dir = join(tempDir(), 'fresh');
    sh(tempDir(), 'init', '-q', '-b', 'main', dir);
    const empty = await worktreeFingerprint(dir);
    expect(empty).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    write(dir, 'a.txt', 'one\n');
    expect(await worktreeFingerprint(dir)).not.toBe(empty);
  });

  it('works in a linked worktree, with its own index', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    const wt = join(tempDir(), 'linked');
    sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
    const clean = await worktreeFingerprint(wt);
    expect(clean).toBe(await worktreeFingerprint(repo));
    write(wt, 'a.txt', 'changed in the worktree\n');
    write(wt, 'extra.txt', 'x\n');
    const edited = await worktreeFingerprint(wt);
    expect(edited).not.toBe(clean);
    // The main checkout did not change.
    expect(await worktreeFingerprint(repo)).toBe(clean);
    const status = sh(wt, 'status', '--porcelain');
    commitAll(wt, 'work');
    expect(await worktreeFingerprint(wt)).toBe(edited);
    expect(status).toMatch(/\?\? extra.txt/);
  });

  it('does not change the linked worktree index either', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    const wt = join(tempDir(), 'linked');
    sh(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
    write(wt, 'untracked.txt', 'u\n');
    const gitDir = sh(wt, 'rev-parse', '--absolute-git-dir').trim();
    const before = readFileSync(join(gitDir, 'index')).toString('hex');
    await worktreeFingerprint(wt);
    expect(readFileSync(join(gitDir, 'index')).toString('hex')).toBe(before);
    expect(sh(wt, 'status', '--porcelain')).toMatch(/\?\? untracked.txt/);
    expect(sh(wt, 'diff', '--cached', '--name-only').trim()).toBe('');
  });
});
