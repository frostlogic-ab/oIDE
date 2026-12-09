import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { pushedElsewhere } from '../src/pushed-elsewhere.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

/** A repo with an `origin` (bare) holding `main` and a PR branch `feat/roles` opened before the agent. */
function setup(): { repo: string; remote: string } {
  const remote = join(tempDir(), 'remote.git');
  sh(dirname(remote), 'init', '-q', '--bare', remote);
  const repo = makeRepo();
  sh(repo, 'remote', 'add', 'origin', remote);
  sh(repo, 'push', '-q', 'origin', 'main');
  sh(repo, 'checkout', '-q', '-b', 'feat/roles');
  write(repo, 'roles.txt', 'roles\n');
  commitAll(repo, 'the PR');
  sh(repo, 'push', '-q', 'origin', 'feat/roles');
  sh(repo, 'checkout', '-q', 'main');
  sh(repo, 'fetch', '-q', 'origin');
  return { repo, remote };
}

describe('pushedElsewhere', () => {
  it("finds the PR branch the agent pushed its own branch's HEAD to", async () => {
    const { repo } = setup();
    // The agent's worktree branch: it takes the PR, fixes its conflicts and pushes to the PR's branch.
    sh(repo, 'checkout', '-q', '-b', 'oide/fix-pr', 'origin/feat/roles');
    write(repo, 'fix.txt', 'fix\n');
    commitAll(repo, 'resolve conflicts');
    expect(await pushedElsewhere(repo, { own: 'oide/fix-pr', base: 'main' })).toEqual([]);
    sh(repo, 'push', '-q', 'origin', 'HEAD:feat/roles');
    expect(await pushedElsewhere(repo, { own: 'oide/fix-pr', base: 'main' })).toEqual([
      { remote: 'origin', branch: 'feat/roles' },
    ]);
  });

  it("does not count the agent's own branch, its base, or a branch that only points at main", async () => {
    const { repo } = setup();
    sh(repo, 'checkout', '-q', '-b', 'oide/own');
    write(repo, 'own.txt', 'own\n');
    commitAll(repo, 'own work');
    sh(repo, 'push', '-q', 'origin', 'oide/own');
    expect(await pushedElsewhere(repo, { own: 'oide/own', base: 'main' })).toEqual([]);
    // Nothing done yet: HEAD is main, and so is some other remote branch.
    sh(repo, 'checkout', '-q', '-b', 'oide/idle', 'main');
    sh(repo, 'push', '-q', 'origin', 'main:release');
    sh(repo, 'fetch', '-q', 'origin');
    expect(await pushedElsewhere(repo, { own: 'oide/idle', base: 'main' })).toEqual([]);
  });
});
