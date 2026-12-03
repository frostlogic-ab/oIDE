import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { prHoldsBranch } from '../src/pr-owner.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

/**
 * A reused branch name: `gh pr view <branch>` hands a new agent the merged PR of an older agent that
 * had the same branch name. Archiving the new agent for it deleted its unpushed commits.
 */
describe('prHoldsBranch', () => {
  it("is false for an older agent's PR on a reused branch name, true for the branch's own PR", async () => {
    const repo = makeRepo();
    // The older agent: its branch, its PR head, then its branch deleted after the merge.
    sh(repo, 'checkout', '-q', '-b', 'oide/fix');
    write(repo, 'old.txt', 'old\n');
    const oldHead = commitAll(repo, 'old agent');
    sh(repo, 'checkout', '-q', 'main');
    sh(repo, 'merge', '-q', '--squash', 'oide/fix');
    commitAll(repo, 'old agent (#1)');
    sh(repo, 'branch', '-q', '-D', 'oide/fix');
    // The new agent gets the same name, from main, and commits work not pushed anywhere.
    sh(repo, 'checkout', '-q', '-b', 'oide/fix');
    write(repo, 'new.txt', 'new\n');
    const newHead = commitAll(repo, 'new agent');
    expect(await prHoldsBranch(repo, { branch: 'oide/fix', prHead: oldHead, prNumber: 1 })).toBe(false);
    // Its own PR: head is the branch, or the branch plus commits pushed from elsewhere.
    expect(await prHoldsBranch(repo, { branch: 'oide/fix', prHead: newHead, prNumber: 2 })).toBe(true);
    write(repo, 'more.txt', 'more\n');
    const later = commitAll(repo, 'pushed from elsewhere');
    sh(repo, 'reset', '-q', '--hard', newHead);
    expect(await prHoldsBranch(repo, { branch: 'oide/fix', prHead: later, prNumber: 2 })).toBe(true);
  });

  it('fetches a PR head it does not have from refs/pull/<n>/head, and counts an undecidable one as not held', async () => {
    const remote = join(tempDir(), 'remote.git');
    sh(dirname(remote), 'init', '-q', '--bare', remote);
    const repo = makeRepo();
    sh(repo, 'remote', 'add', 'origin', remote);
    sh(repo, 'checkout', '-q', '-b', 'oide/fix');
    write(repo, 'a.txt', 'a\n');
    commitAll(repo, 'agent work');
    // Someone else adds a commit to the PR on the forge; this clone never saw it.
    const other = join(tempDir(), 'other');
    sh(dirname(other), 'clone', '-q', repo, other);
    sh(other, 'checkout', '-q', 'oide/fix');
    write(other, 'b.txt', 'b\n');
    const prHead = commitAll(other, 'update branch on the forge');
    sh(other, 'push', '-q', remote, 'HEAD:refs/pull/9/head');
    expect(await prHoldsBranch(repo, { branch: 'oide/fix', prHead, prNumber: 9 })).toBe(true);
    // Not on the remote either: no guess.
    expect(await prHoldsBranch(repo, { branch: 'oide/fix', prHead: 'f'.repeat(40), prNumber: 10 })).toBe(false);
  });

  it('is false without a PR head, true when the branch is gone (nothing left to lose)', async () => {
    const repo = makeRepo();
    sh(repo, 'branch', 'oide/x');
    expect(await prHoldsBranch(repo, { branch: 'oide/x', prHead: undefined, prNumber: 1 })).toBe(false);
    expect(await prHoldsBranch(repo, { branch: 'oide/gone', prHead: 'a'.repeat(40), prNumber: 1 })).toBe(true);
    expect(await prHoldsBranch(repo, { branch: '--upload-pack=x', prHead: 'a'.repeat(40), prNumber: 1 })).toBe(false);
  });

  it('git failing is not "the branch is gone": never archived on a guess', async () => {
    // Not a repository (or a git that times out): rev-parse fails with 128, not 1.
    const notRepo = tempDir('oide-not-a-repo-');
    expect(await prHoldsBranch(notRepo, { branch: 'oide/x', prHead: 'a'.repeat(40), prNumber: 1 })).toBe(false);
    expect(await prHoldsBranch(join(notRepo, 'missing'), { branch: 'oide/x', prHead: 'a'.repeat(40), prNumber: 1 })).toBe(false);
  });
});
