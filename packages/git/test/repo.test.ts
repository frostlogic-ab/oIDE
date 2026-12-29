import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { toolInstallDirs } from '../src/bin.js';
import { Git, GitError, GitNotFoundError } from '../src/git.js';
import { parseStatusV2, status, syncState } from '../src/status.js';
import { changedFiles, countAddedLines, diffStat, diffSummary, fileDiffs, parseNumstatZ } from '../src/diff.js';
import { synthesizeAddedPatch } from '../src/patch.js';
import { fileHistory, log } from '../src/log.js';
import { mergeLocal, predictConflicts } from '../src/merge.js';
import { commit, discard } from '../src/commit.js';
import { PUSH_REJECTED, fetch, isPushRejected, mergeRemoteBranch, pull, push, pushRemote } from '../src/remote.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

describe('Git runner', () => {
  it('runs git, reports stderr on failure, and never prompts', async () => {
    const repo = makeRepo();
    const git = new Git({ cwd: repo });
    expect(await git.isRepo()).toBe(true);
    expect(await git.currentBranch()).toBe('main');
    await expect(git.run(['rev-parse', '--verify', 'nope'])).rejects.toBeInstanceOf(GitError);
    try {
      await git.run(['checkout', 'does-not-exist']);
    } catch (e) {
      expect((e as GitError).stderr).toMatch(/did not match|pathspec/);
      expect((e as GitError).exitCode).not.toBe(0);
    }
    expect(await git.revParse('HEAD')).toMatch(/^[0-9a-f]{40}$/);
    expect(await git.revParse('nope')).toBeUndefined();
  });
});

describe('isRepo without a git to ask', () => {
  it('throws GitNotFoundError when git cannot be started, and is false for a plain or missing folder', async () => {
    const dir = tempDir();
    await expect(new Git({ cwd: dir, gitBinary: join(dir, 'no-git') }).isRepo()).rejects.toBeInstanceOf(GitNotFoundError);
    expect(await new Git({ cwd: dir }).isRepo()).toBe(false);
    // Also ENOENT, but about the folder.
    expect(await new Git({ cwd: join(dir, 'gone') }).isRepo()).toBe(false);
  });

  it.skipIf(process.platform === 'win32')("takes macOS's placeholder git for no git", async () => {
    const dir = tempDir();
    const bin = join(dir, 'git');
    writeFileSync(bin, '#!/bin/sh\necho "xcode-select: note: No developer tools were found, requesting install." >&2\nexit 1\n', { mode: 0o755 });
    await expect(new Git({ cwd: dir, gitBinary: bin }).isRepo()).rejects.toBeInstanceOf(GitNotFoundError);
  });
});

describe('toolInstallDirs', () => {
  it('lists the installers\' folders, absolute ones only', () => {
    expect(toolInstallDirs('git', { ProgramFiles: 'C:\\Program Files', ProgramW6432: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', 'ProgramFiles(x86)': 'rel' }, 'win32')).toEqual([
      'C:\\Program Files\\Git\\cmd',
      'C:\\Users\\a\\AppData\\Local\\Programs\\Git\\cmd',
    ]);
    expect(toolInstallDirs('gh', { ProgramFiles: 'C:\\Program Files' }, 'win32')).toEqual(['C:\\Program Files\\GitHub CLI']);
    expect(toolInstallDirs('git', {}, 'darwin')).toContain('/opt/homebrew/bin');
    expect(toolInstallDirs('git', {}, 'linux')).toEqual([]);
  });
});

describe('status', () => {
  it('parses porcelain v2 with branch, renames, unmerged and untracked', () => {
    const text = [
      '# branch.oid abc',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +2 -3',
      '1 .M N... 100644 100644 100644 a b src/my file.ts',
      '2 R. N... 100644 100644 100644 a b R100 new name.ts',
      'old name.ts',
      'u UU N... 100644 100644 100644 100644 a b c conflict.ts',
      '? untracked dir/f.txt',
      '',
    ].join('\0');
    const s = parseStatusV2(text);
    expect(s).toMatchObject({ branch: 'feature/x', upstream: 'origin/feature/x', ahead: 2, behind: 3, detached: false });
    expect(s.entries.map((e) => [e.path, e.kind, e.staged, e.unstaged])).toEqual([
      ['src/my file.ts', 'changed', false, true],
      ['new name.ts', 'renamed', true, false],
      ['conflict.ts', 'unmerged', true, true],
      ['untracked dir/f.txt', 'untracked', false, true],
    ]);
    expect(s.entries[1]!.origPath).toBe('old name.ts');
  });

  it('reads a real checkout with upstream ahead/behind', async () => {
    const origin = makeRepo({ 'a.txt': 'a\n' });
    const clone = join(tempDir(), 'clone');
    sh(origin, 'clone', '-q', origin, clone);
    write(origin, 'b.txt', 'b\n');
    commitAll(origin, 'origin moves');
    write(clone, 'c.txt', 'c\n');
    commitAll(clone, 'local work');
    write(clone, 'dirty.txt', 'x');
    write(clone, 'a.txt', 'changed\n');
    await fetch(clone);
    const st = await syncState(clone, { lastFetchAt: 5 });
    expect(st).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 1, behind: 1, lastFetchAt: 5 });
    expect(st.dirtyFiles.sort()).toEqual(['a.txt', 'dirty.txt']);
    const full = await status(clone);
    expect(full.oid).toMatch(/^[0-9a-f]{40}$/);
  });
});

describe('diff', () => {
  it('counts committed + uncommitted + untracked changes against the merge-base once', async () => {
    const repo = makeRepo({ 'a.txt': '1\n2\n3\n', 'del.txt': 'gone\n', 'ren.txt': 'r1\nr2\nr3\nr4\nr5\n' });
    sh(repo, 'checkout', '-q', '-b', 'oide/x');
    write(repo, 'a.txt', '1\nTWO\n3\n');
    commitAll(repo, 'commit on branch');
    // main moves on; must not show up in the agent diff
    sh(repo, 'checkout', '-q', 'main');
    write(repo, 'main-only.txt', 'm\n');
    commitAll(repo, 'main moves');
    sh(repo, 'checkout', '-q', 'oide/x');
    // uncommitted edits on top of the commit
    write(repo, 'a.txt', '1\nTWO\n3\n4\n');
    rmSync(join(repo, 'del.txt'));
    sh(repo, 'mv', 'ren.txt', 'renamed.txt');
    write(repo, 'new dir/new file.txt', 'n1\nn2\n');
    write(repo, 'bin.dat', Buffer.from([0, 1, 2, 3, 0]));

    const stat = await diffStat(repo, 'main');
    const files = await fileDiffs(repo, 'main');
    const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
    expect(Object.keys(byPath).sort()).toEqual(['a.txt', 'bin.dat', 'del.txt', 'new dir/new file.txt', 'renamed.txt']);
    expect(byPath['a.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1 });
    expect(byPath['del.txt']).toMatchObject({ status: 'deleted', deletions: 1 });
    expect(byPath['renamed.txt']).toMatchObject({ status: 'renamed', oldPath: 'ren.txt' });
    expect(byPath['new dir/new file.txt']).toMatchObject({ status: 'added', additions: 2, binary: false });
    expect(byPath['new dir/new file.txt']!.patch).toBe('@@ -0,0 +1,2 @@\n+n1\n+n2\n');
    expect(byPath['bin.dat']).toMatchObject({ status: 'added', binary: true });
    expect(stat).toEqual({ files: 5, additions: 4, deletions: 2 });

    expect(await changedFiles(repo, 'main')).toEqual(['a.txt', 'bin.dat', 'del.txt', 'new dir/new file.txt', 'renamed.txt']);
    expect(await changedFiles(repo, 'main', { includeUncommitted: false })).toEqual(['a.txt']);
    expect(await diffStat(repo, 'main', { includeUncommitted: false })).toEqual({ files: 1, additions: 1, deletions: 1 });

    // One-pass summary matches the separate calls.
    expect(await diffSummary(repo, 'main')).toEqual({ stat, files: await changedFiles(repo, 'main') });
    expect(await diffSummary(repo, 'main', { includeUncommitted: false })).toEqual({
      stat: { files: 1, additions: 1, deletions: 1 },
      files: ['a.txt'],
    });
  });

  it('counts untracked lines from bytes exactly like the synthesized patch', () => {
    const samples = ['', '\n', '\n\n', 'a', 'a\n', 'a\nb', 'a\r\nb\r\n', 'a\rb', 'h\u00e9llo\n\u{1F600}', '\n\nx'];
    for (const text of samples) expect(countAddedLines(Buffer.from(text, 'utf8'))).toBe(synthesizeAddedPatch(text).additions);
  });

  it('counts many untracked files like the patches Review shows, treating binary files as 0', async () => {
    const repo = makeRepo({ 'a.txt': '1\n' });
    sh(repo, 'checkout', '-q', '-b', 'oide/y');
    let expected = 0;
    for (let i = 0; i < 20; i++) {
      const text = 'x\n'.repeat(i) + (i % 3 === 0 ? 'tail' : '');
      write(repo, `u/f${String(i).padStart(2, '0')}.txt`, text);
      expected += synthesizeAddedPatch(text).additions;
    }
    write(repo, 'u/crlf.txt', 'a\r\nb\r\n');
    write(repo, 'u/bin.dat', Buffer.from([1, 0, 2]));
    const stat = await diffStat(repo, 'main');
    expect(stat).toEqual({ files: 22, additions: expected + 2, deletions: 0 });
    expect(stat.additions).toBe((await fileDiffs(repo, 'main')).reduce((n, f) => n + f.additions, 0));
  });

  it('shows an untracked symlink as its target path, never the file it points at', async (ctx) => {
    const repo = makeRepo();
    const secret = join(tempDir(), 'secret.txt');
    writeFileSync(secret, 'TOP SECRET\n');
    try {
      symlinkSync(secret, join(repo, 'leak'));
    } catch {
      ctx.skip(); // Windows without the symlink privilege
    }
    const files = await fileDiffs(repo, 'main');
    const leak = files.find((f) => f.path === 'leak');
    expect(leak).toMatchObject({ status: 'added', binary: false, additions: 1 });
    expect(leak!.patch).toContain(secret);
    expect(leak!.patch).not.toContain('TOP SECRET');
  });

  it('parses numstat -z renames', () => {
    expect(parseNumstatZ('1\t2\ta.txt\0' + '0\t0\t\0old.txt\0new.txt\0' + '-\t-\tb.png\0')).toEqual([
      { path: 'a.txt', additions: 1, deletions: 2, binary: false },
      { path: 'new.txt', oldPath: 'old.txt', additions: 0, deletions: 0, binary: false },
      { path: 'b.png', additions: 0, deletions: 0, binary: true },
    ]);
  });
});

describe('log and commit', () => {
  it('commits selected files with the Oide-Agent trailer and reads it back', async () => {
    const repo = makeRepo({ 'keep.txt': 'k\n', 'gone.txt': 'g\n' });
    write(repo, 'picked.txt', 'p\n');
    write(repo, 'not-picked.txt', 'n\n');
    rmSync(join(repo, 'gone.txt'));
    const c = await commit(repo, { message: 'Add picked\n\nLonger body.', files: ['picked.txt', 'gone.txt'], agent: 'Scaffold agent' });
    expect(c).toMatchObject({ message: 'Add picked', author: 'Test User', agent: 'Scaffold agent' });
    expect(c.body).toContain('Longer body.');
    const st = await status(repo);
    expect(st.entries.map((e) => e.path)).toEqual(['not-picked.txt']);

    const all = await commit(repo, { message: 'Everything else' });
    expect(all.agent).toBeUndefined();
    const commits = await log(repo, 'HEAD', 10);
    expect(commits.map((x) => x.message)).toEqual(['Everything else', 'Add picked', 'init']);
    expect(commits[1]!.ts).toBeGreaterThan(1_600_000_000_000);
    const hist = await fileHistory(repo, 'picked.txt');
    expect(hist.map((x) => x.message)).toEqual(['Add picked']);
  });

  it('reverts picked changes: edits, deletions, staged and untracked files and renames', async () => {
    const repo = makeRepo({ 'edit.txt': 'e\n', 'gone.txt': 'g\n', 'keep.txt': 'k\n', 'old.txt': 'o\n', 'a b.txt': 'x\n' });
    write(repo, 'edit.txt', 'changed\n');
    write(repo, 'keep.txt', 'mine\n');
    write(repo, 'a b.txt', 'spaced\n');
    rmSync(join(repo, 'gone.txt'));
    write(repo, 'new/staged.txt', 's\n');
    write(repo, 'new/untracked[1].txt', 'u\n');
    sh(repo, 'add', 'new/staged.txt');
    sh(repo, 'mv', 'old.txt', 'renamed.txt');

    const reverted = await discard(repo, {
      files: ['edit.txt', 'gone.txt', 'new/staged.txt', 'new/untracked[1].txt', 'renamed.txt', 'a b.txt', 'not-a-change.txt', '../outside.txt'],
    });
    expect(reverted.sort()).toEqual(['a b.txt', 'edit.txt', 'gone.txt', 'new/staged.txt', 'new/untracked[1].txt', 'renamed.txt']);
    expect((await status(repo)).entries.map((e) => e.path)).toEqual(['keep.txt']);
    expect(readFileSync(join(repo, 'edit.txt'), 'utf8')).toBe('e\n');
    expect(existsSync(join(repo, 'gone.txt'))).toBe(true);
    expect(existsSync(join(repo, 'old.txt'))).toBe(true);
    expect(existsSync(join(repo, 'renamed.txt'))).toBe(false);
    expect(existsSync(join(repo, 'new/staged.txt'))).toBe(false);
    expect(existsSync(join(repo, 'new/untracked[1].txt'))).toBe(false);

    expect(await discard(repo)).toEqual(['keep.txt']);
    expect((await status(repo)).entries).toEqual([]);
    await expect(discard(repo)).rejects.toThrow(/no uncommitted changes/);
    await expect(discard(repo, { files: [] })).rejects.toThrow(/No files selected/);
  });

  it('returns no commits for an unborn branch', async () => {
    const dir = join(tempDir(), 'empty');
    mkdirSync(dir);
    sh(dir, 'init', '-q', '-b', 'main');
    expect(await log(dir)).toEqual([]);
    const st = await syncState(dir);
    expect(st.branch).toBe('main');
  });
});

describe('merge', () => {
  function conflicting() {
    const repo = makeRepo({ 'f.txt': 'a\nb\nc\n', 'other.txt': 'o\n' });
    sh(repo, 'checkout', '-q', '-b', 'oide/x');
    write(repo, 'f.txt', 'a\nX\nc\n');
    commitAll(repo, 'x');
    sh(repo, 'checkout', '-q', '-b', 'oide/y', 'main');
    write(repo, 'f.txt', 'a\nY\nc\n');
    commitAll(repo, 'y');
    sh(repo, 'checkout', '-q', '-b', 'oide/z', 'main');
    write(repo, 'other.txt', 'z\n');
    commitAll(repo, 'z');
    sh(repo, 'checkout', '-q', 'main');
    return repo;
  }

  it('predicts conflicts with merge-tree', async () => {
    const repo = conflicting();
    expect(await predictConflicts(repo, 'oide/x', 'oide/y')).toMatchObject({ conflicts: true, files: ['f.txt'] });
    const clean = await predictConflicts(repo, 'oide/x', 'oide/z');
    expect(clean.conflicts).toBe(false);
    expect(clean.tree).toMatch(/^[0-9a-f]{40}$/);
  });

  it('merges with --no-ff and aborts on conflicts', async () => {
    const repo = conflicting();
    const ok = await mergeLocal(repo, 'oide/x');
    expect(ok.ok).toBe(true);
    expect(sh(repo, 'rev-list', '--parents', '-n1', 'HEAD').trim().split(' ')).toHaveLength(3);
    const bad = await mergeLocal(repo, 'oide/y');
    expect(bad).toMatchObject({ ok: false, conflicts: ['f.txt'] });
    expect(existsSync(join(repo, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('');
    expect((await mergeLocal(repo, 'nope')).error).toMatch(/Unknown branch/);
  });
});

// Genuinely slow (wiki testing.md, "Load and flakes"): every push, fetch and clone to a local remote
// starts git-receive-pack or git-upload-pack, through MSYS sh.exe on Windows; these tests take 3-7 s on
// an idle machine and 3-4 times that while other agents and a second test run share it.
describe('remote', { timeout: 60_000 }, () => {
  it('pulls fast-forward only and pushes with upstream', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'x.txt': '1\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    write(a, 'y.txt', '2\n');
    commitAll(a, 'second');
    await push(a);
    await pull(b);
    expect(existsSync(join(b, 'y.txt'))).toBe(true);
    // diverged: ff-only refuses instead of merging
    write(a, 'z.txt', '3\n');
    commitAll(a, 'third');
    await push(a);
    write(b, 'w.txt', '4\n');
    commitAll(b, 'local');
    await expect(pull(b)).rejects.toBeInstanceOf(GitError);
    writeFileSync(join(b, 'unused'), '');
  });

  it('a first push goes to the only remote even when it is not called origin', async () => {
    const bare = join(tempDir(), 'gh.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'x.txt': '1\n' });
    sh(a, 'remote', 'add', 'github', bare);
    expect(await pushRemote(a)).toBe('github');
    await push(a);
    expect(sh(bare, 'rev-parse', 'main').trim()).toBe(sh(a, 'rev-parse', 'HEAD').trim());
    expect(sh(a, 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('github/main');
    // With several remotes, git's own config decides; without any, origin.
    sh(a, 'remote', 'add', 'fork', bare);
    expect(await pushRemote(a, 'other')).toBe('origin');
    sh(a, 'config', 'remote.pushDefault', 'fork');
    expect(await pushRemote(a, 'other')).toBe('fork');
    sh(a, 'config', 'branch.other.pushRemote', 'github');
    expect(await pushRemote(a, 'other')).toBe('github');
  });

  it('a rejected push says so plainly; mergeRemoteBranch takes the remote commits so the next push goes through', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'x.txt': '1\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    write(b, 'remote.txt', 'r\n');
    commitAll(b, 'on the remote');
    sh(b, 'push', '-q', 'origin', 'main');
    write(a, 'local.txt', 'l\n');
    commitAll(a, 'local');
    const err = await push(a).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(PUSH_REJECTED);
    expect(isPushRejected(err)).toBe(true);
    expect(await mergeRemoteBranch(a, 'origin', 'main')).toEqual({ ok: true, conflicts: [], merged: true });
    await push(a);
    expect(existsSync(join(a, 'remote.txt'))).toBe(true);
    // Nothing new: no merge.
    expect(await mergeRemoteBranch(a, 'origin', 'main')).toEqual({ ok: true, conflicts: [], merged: false });
  });

  it('never puts a remote name that reads as an option on the command line (SEC-21)', async () => {
    const a = makeRepo({ 'x.txt': '1\n' });
    const marker = join(a, 'PWNED');
    sh(a, 'config', 'remote.--receive-pack=touch PWNED; false #.url', join(tempDir(), 'nowhere.git'));
    expect(await pushRemote(a)).toBe('origin');
    await expect(push(a, { branch: 'main', setUpstream: true })).rejects.toBeInstanceOf(GitError);
    expect(existsSync(marker)).toBe(false);
    await expect(push(a, { remote: '--receive-pack=touch PWNED', branch: 'main' })).rejects.toThrow(/Invalid remote/);
    expect(existsSync(marker)).toBe(false);
  });

  it('a branch that tracks its base on another remote still pushes to origin (its PR lives there)', async () => {
    const bare = join(tempDir(), 'up.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'x.txt': '1\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    sh(a, 'remote', 'add', 'upstream', bare);
    sh(a, 'fetch', '-q', 'upstream');
    await push(a, { remote: 'upstream', branch: 'main' });
    sh(a, 'fetch', '-q', 'upstream');
    sh(a, 'branch', '--track', 'oide/x', 'upstream/main');
    expect(sh(a, 'config', 'branch.oide/x.remote').trim()).toBe('upstream');
    expect(await pushRemote(a, 'oide/x')).toBe('origin');
    // Tracking its own name there: that remote is where it lives.
    sh(a, 'config', 'branch.oide/x.merge', 'refs/heads/oide/x');
    expect(await pushRemote(a, 'oide/x')).toBe('upstream');
  });

  it('isPushRejected: only a non-fast-forward per-ref line, not a hook refusal or a branch named like one', () => {
    const err = (stderr: string) => new GitError('git push failed: …', ['push'], 1, stderr, '');
    expect(isPushRejected(err(' ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs'))).toBe(true);
    expect(isPushRejected(err(' ! [rejected]        main -> main (non-fast-forward)'))).toBe(true);
    expect(isPushRejected(err(' ! [remote rejected] main -> main (protected branch hook declined)'))).toBe(false);
    expect(isPushRejected(err('To https://example.com/non-fast-forward.git\n ! [remote rejected] oide/fix-non-fast-forward -> oide/fix-non-fast-forward (pre-receive hook declined)'))).toBe(false);
    expect(isPushRejected(new GitError(PUSH_REJECTED, ['push'], 1, '', ''))).toBe(true);
  });

  it('mergeRemoteBranch refuses a rewritten remote branch, or a branch that is not checked out', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'f.txt': 'base\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    await push(a);
    write(a, 'g.txt', 'one\n');
    commitAll(a, 'one');
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    sh(b, 'reset', '-q', '--hard', 'HEAD~1');
    write(b, 'h.txt', 'rewritten\n');
    commitAll(b, 'rewritten');
    sh(b, 'push', '-q', '--force', 'origin', 'main');
    const head = sh(a, 'rev-parse', 'HEAD').trim();
    await expect(mergeRemoteBranch(a, 'origin', 'main')).rejects.toThrow(/was rewritten/);
    expect(sh(a, 'rev-parse', 'HEAD').trim()).toBe(head);
    sh(a, 'checkout', '-q', '-b', 'other');
    await expect(mergeRemoteBranch(a, 'origin', 'main')).rejects.toThrow(/not checked out/);
  });

  it('mergeRemoteBranch still refuses a rewrite that a background fetch already picked up', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'f.txt': 'base\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    await push(a);
    write(a, 'g.txt', 'one\n');
    commitAll(a, 'one');
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    // A content change too, so only the reflog check (not --cherry-mark) can see the rewrite.
    write(b, 'g.txt', 'one, rewritten\n');
    sh(b, 'add', '-A');
    sh(b, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--amend', '-m', 'one (rewritten)');
    sh(b, 'push', '-q', '--force', 'origin', 'main');
    sh(a, 'fetch', '-q', '--prune'); // the background fetch, before anyone pushes
    write(a, 'h.txt', 'two\n');
    commitAll(a, 'two');
    await expect(mergeRemoteBranch(a, 'origin', 'main')).rejects.toThrow(/was rewritten/);
  });

  it('mergeRemoteBranch merges even with merge.ff=only, and signs the merge with the Oide-Agent trailer', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'f.txt': 'base\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    sh(a, 'config', 'merge.ff', 'only');
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    write(b, 'remote.txt', 'r\n');
    commitAll(b, 'remote');
    sh(b, 'push', '-q', 'origin', 'main');
    write(a, 'local.txt', 'l\n');
    commitAll(a, 'local');
    expect(await mergeRemoteBranch(a, 'origin', 'main', { agent: 'Fix CI' })).toEqual({ ok: true, conflicts: [], merged: true });
    expect(sh(a, 'log', '-1', '--format=%B')).toContain('Oide-Agent: Fix CI');
  });

  it('mergeRemoteBranch aborts on conflicts and leaves the checkout as it was', async () => {
    const bare = join(tempDir(), 'origin.git');
    sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
    const a = makeRepo({ 'f.txt': 'base\n' });
    sh(a, 'remote', 'add', 'origin', bare);
    await push(a);
    const b = join(tempDir(), 'b');
    sh(a, 'clone', '-q', bare, b);
    write(b, 'f.txt', 'theirs\n');
    commitAll(b, 'theirs');
    sh(b, 'push', '-q', 'origin', 'main');
    write(a, 'f.txt', 'ours\n');
    commitAll(a, 'ours');
    const head = sh(a, 'rev-parse', 'HEAD').trim();
    expect(await mergeRemoteBranch(a, 'origin', 'main')).toEqual({ ok: false, conflicts: ['f.txt'], merged: false });
    expect(sh(a, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(existsSync(join(a, '.git', 'MERGE_HEAD'))).toBe(false);
    expect(sh(a, 'status', '--porcelain').trim()).toBe('');
  });
});
