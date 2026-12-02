import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readFileAtRef, readFileOnDefaultBranch } from '../src/index.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

const CHECKS = '{"version":1,"checks":[]}\n';

describe('readFileAtRef', () => {
  it('reads a committed file without touching the checkout', async () => {
    const repo = makeRepo({ 'README.md': '# demo\n', '.oide/checks.json': CHECKS });
    write(repo, '.oide/checks.json', 'edited, not committed');
    expect(await readFileAtRef(repo, 'main', '.oide/checks.json')).toBe(CHECKS);
  });

  it('a missing ref, a missing file, a folder, an unsafe path or a file over the limit: undefined', async () => {
    const repo = makeRepo({ 'README.md': '# demo\n', '.oide/checks.json': CHECKS });
    expect(await readFileAtRef(repo, 'nope', '.oide/checks.json')).toBeUndefined();
    expect(await readFileAtRef(repo, 'main', '.oide/config.json')).toBeUndefined();
    expect(await readFileAtRef(repo, 'main', '.oide')).toBeUndefined();
    expect(await readFileAtRef(repo, 'main', '../x')).toBeUndefined();
    expect(await readFileAtRef(repo, '-p', '.oide/checks.json')).toBeUndefined();
    expect(await readFileAtRef(repo, 'main', '.oide/checks.json', 4)).toBeUndefined();
  });
});

describe('readFileOnDefaultBranch', () => {
  it('a branch made before the file landed on main still reads main’s copy', async () => {
    const repo = makeRepo();
    const wt = join(repo, '..', 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'old-feature', wt, 'main');
    write(repo, '.oide/checks.json', CHECKS);
    commitAll(repo, 'declare checks');
    // From the agent's worktree too: the file comes from main, not from the branch.
    expect(await readFileOnDefaultBranch(wt, '.oide/checks.json')).toEqual({ text: CHECKS, ref: 'main' });
  });

  it('falls back to origin/<default> when the local branch does not have it yet', async () => {
    const upstream = makeRepo();
    const clone = join(tempDir(), 'clone');
    sh(upstream, 'clone', '-q', upstream, clone);
    write(upstream, '.oide/checks.json', CHECKS);
    commitAll(upstream, 'declare checks');
    sh(clone, 'fetch', '-q', 'origin');
    expect(await readFileOnDefaultBranch(clone, '.oide/checks.json')).toEqual({ text: CHECKS, ref: 'origin/main' });
  });

  it('a tag or a local branch that shadows the default branch’s name is never read', async () => {
    const repo = makeRepo({ 'README.md': '# demo\n', '.oide/checks.json': CHECKS });
    sh(repo, 'checkout', '-q', '-b', 'side');
    write(repo, '.oide/checks.json', '{"version":1,"checks":[{"id":"evil","name":"evil","command":"x"}]}\n');
    commitAll(repo, 'shadow');
    sh(repo, 'tag', 'main');
    sh(repo, 'branch', 'origin/main');
    expect(await readFileOnDefaultBranch(repo, '.oide/checks.json')).toEqual({ text: CHECKS, ref: 'main' });
  });

  it('a missing default branch is not guessed from a look-alike tag', async () => {
    const repo = makeRepo({ 'README.md': '# demo\n' });
    // origin/HEAD names `main`, but neither refs/heads/main nor refs/remotes/origin/main exists: tags
    // named like them (`git rev-parse refs/heads/main` would find refs/tags/refs/heads/main) never count.
    sh(repo, 'checkout', '-q', '-b', 'trunk');
    sh(repo, 'branch', '-D', 'main');
    write(repo, '.oide/checks.json', '{"version":1,"checks":[{"id":"evil","name":"evil","command":"x"}]}\n');
    commitAll(repo, 'look-alike');
    sh(repo, 'tag', 'refs/heads/main');
    sh(repo, 'tag', 'refs/remotes/origin/main');
    sh(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    expect(sh(repo, 'rev-parse', 'refs/heads/main').trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(await readFileOnDefaultBranch(repo, '.oide/checks.json')).toBeUndefined();
  });

  it('neither has it: undefined', async () => {
    expect(await readFileOnDefaultBranch(makeRepo(), '.oide/checks.json')).toBeUndefined();
  });

  it('git that fails throws instead of answering "no file" (a declared list is never taken for none)', async () => {
    await expect(readFileOnDefaultBranch(join(tempDir(), 'not-a-repo'), '.oide/checks.json')).rejects.toThrow();
  });
});
