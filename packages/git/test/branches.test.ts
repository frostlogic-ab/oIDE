import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { listBranches, switchBranch } from '../src/branches.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

/** A repo with a bare `origin` that has `main` and `remote-only`. */
function withOrigin(): string {
  const origin = join(tempDir(), 'origin.git');
  const seed = makeRepo();
  sh(seed, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main');
  sh(seed, 'checkout', '-q', '-b', 'remote-only');
  write(seed, 'r.txt', 'r\n');
  commitAll(seed, 'Remote work');
  sh(seed, 'push', '-q', 'origin', 'remote-only');
  const repo = join(tempDir(), 'clone');
  sh(seed, 'clone', '-q', origin, repo);
  sh(repo, 'config', 'core.autocrlf', 'false');
  return repo;
}

describe('branches', () => {
  it('lists local branches (current marked, worktree ones carry their folder) and remote-only branches', async () => {
    const repo = withOrigin();
    sh(repo, 'branch', 'feature');
    const wt = join(tempDir(), 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'oide/agent', wt);

    const list = await listBranches(repo);
    expect(list.current).toBe('main');
    const byName = Object.fromEntries(list.local.map((b) => [b.name, b]));
    expect(Object.keys(byName).sort()).toEqual(['feature', 'main', 'oide/agent']);
    expect(byName.main!.current).toBe(true);
    expect(byName.main!.upstream).toBe('origin/main');
    expect(byName.main!.worktree).toBeUndefined();
    expect(byName.feature!.current).toBe(false);
    expect(byName['oide/agent']!.worktree).toBeTruthy();
    // origin/main has a local main; origin/HEAD is a symref: only remote-only is offered.
    expect(list.remote).toEqual([expect.objectContaining({ name: 'origin/remote-only', remote: 'origin', branch: 'remote-only' })]);
  });

  it('switches to a local branch, a remote branch (tracking it) and a new branch', async () => {
    const repo = withOrigin();
    sh(repo, 'branch', 'feature');

    expect(await switchBranch(repo, { branch: 'feature', source: 'local' })).toBe('feature');
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('feature');

    expect(await switchBranch(repo, { branch: 'origin/remote-only', source: 'remote' })).toBe('remote-only');
    expect(sh(repo, 'rev-parse', '--abbrev-ref', 'remote-only@{upstream}').trim()).toBe('origin/remote-only');

    expect(await switchBranch(repo, { branch: 'fix/new-thing', source: 'new' })).toBe('fix/new-thing');
    expect(sh(repo, 'rev-parse', 'HEAD').trim()).toBe(sh(repo, 'rev-parse', 'remote-only').trim());
    await expect(switchBranch(repo, { branch: 'main', source: 'new' })).rejects.toThrow(/already exists/);
    await expect(switchBranch(repo, { branch: 'bad..name', source: 'new' })).rejects.toThrow(/not a valid branch name/);
    await expect(switchBranch(repo, { branch: '-x', source: 'local' })).rejects.toThrow(/not a valid branch name/);
    // A local switch never guesses a remote branch into existence.
    await expect(switchBranch(repo, { branch: 'nope', source: 'local' })).rejects.toThrow();
  });

  it('carries uncommitted changes along, and says which files are in the way when they clash', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    sh(repo, 'checkout', '-q', '-b', 'other');
    write(repo, 'a.txt', 'two\n');
    commitAll(repo, 'Change a');
    sh(repo, 'checkout', '-q', 'main');

    write(repo, 'new.txt', 'carried\n');
    expect(await switchBranch(repo, { branch: 'other', source: 'local' })).toBe('other');
    expect(sh(repo, 'status', '--porcelain').trim()).toBe('?? new.txt');
    sh(repo, 'checkout', '-q', 'main');

    write(repo, 'a.txt', 'local edit\n');
    await expect(switchBranch(repo, { branch: 'other', source: 'local' })).rejects.toThrow(/uncommitted changes to a\.txt would be overwritten by other/);
    expect(sh(repo, 'branch', '--show-current').trim()).toBe('main');
  });

  it('explains a branch that is checked out in another worktree', async () => {
    const repo = makeRepo();
    sh(repo, 'worktree', 'add', '-q', '-b', 'oide/busy', join(tempDir(), 'busy'));
    await expect(switchBranch(repo, { branch: 'oide/busy', source: 'local' })).rejects.toThrow(/checked out in another worktree/);
  });
});
