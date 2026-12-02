import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GitError } from '../src/git.js';
import { pull, pullDiverged, push } from '../src/remote.js';
import { syncState } from '../src/status.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

/** `origin` has a commit `local` lacks and `local` has a commit `origin` lacks. */
async function diverged(theirs: Record<string, string>, ours: Record<string, string>): Promise<string> {
  const bare = join(tempDir(), 'origin.git');
  sh(tempDir(), 'init', '-q', '--bare', '-b', 'main', bare);
  const a = makeRepo({ 'shared.txt': 'one\ntwo\nthree\n' });
  sh(a, 'remote', 'add', 'origin', bare);
  await push(a);
  const b = join(tempDir(), 'b');
  sh(a, 'clone', '-q', bare, b);
  sh(b, 'config', 'core.autocrlf', 'false');
  for (const [k, v] of Object.entries(theirs)) write(a, k, v);
  commitAll(a, 'theirs');
  await push(a);
  for (const [k, v] of Object.entries(ours)) write(b, k, v);
  commitAll(b, 'ours');
  sh(b, 'fetch', '-q');
  return b;
}

// Genuinely slow (wiki testing.md, "Load and flakes"): each test clones, fetches and pulls through a
// local remote (git-upload-pack, through MSYS sh.exe on Windows); 2-7 s on an idle machine and 3-4 times
// that while other agents and a second test run share it.
describe('pullDiverged', { timeout: 60_000 }, () => {
  it('fast-forward-only pull refuses a diverged branch', async () => {
    const b = await diverged({ 'theirs.txt': 't\n' }, { 'ours.txt': 'o\n' });
    expect(await syncState(b)).toMatchObject({ ahead: 1, behind: 1 });
    const err = await pull(b).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    // hint: lines are dropped from the message
    expect((err as Error).message).not.toMatch(/hint:/);
  });

  it('rebase replays local commits on the upstream (linear, nothing behind)', async () => {
    const b = await diverged({ 'theirs.txt': 't\n' }, { 'ours.txt': 'o\n' });
    const r = await pullDiverged(b, 'rebase');
    expect(r).toMatchObject({ ok: true, conflicts: [] });
    expect(await syncState(b)).toMatchObject({ ahead: 1, behind: 0 });
    expect(sh(b, 'log', '--format=%s').trim().split('\n')).toEqual(['ours', 'theirs', 'init']);
  });

  it('merge makes a merge commit', async () => {
    const b = await diverged({ 'theirs.txt': 't\n' }, { 'ours.txt': 'o\n' });
    const r = await pullDiverged(b, 'merge');
    expect(r.ok).toBe(true);
    expect(await syncState(b)).toMatchObject({ ahead: 2, behind: 0 });
    expect(sh(b, 'log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
  });

  it('keeps uncommitted files through the rebase', async () => {
    const b = await diverged({ 'theirs.txt': 't\n' }, { 'ours.txt': 'o\n' });
    writeFileSync(join(b, 'shared.txt'), 'one\ntwo\nthree\nfour\n');
    const r = await pullDiverged(b, 'rebase');
    expect(r.ok).toBe(true);
    expect(readFileSync(join(b, 'shared.txt'), 'utf8')).toBe('one\ntwo\nthree\nfour\n');
    expect(existsSync(join(b, 'theirs.txt'))).toBe(true);
  });

  for (const strategy of ['rebase', 'merge'] as const) {
    it(`${strategy}: a conflict is aborted and reported, the checkout is untouched`, async () => {
      const b = await diverged({ 'shared.txt': 'one\nTHEIRS\nthree\n' }, { 'shared.txt': 'one\nOURS\nthree\n' });
      const head = sh(b, 'rev-parse', 'HEAD').trim();
      const r = await pullDiverged(b, strategy);
      expect(r).toMatchObject({ ok: false, conflicts: ['shared.txt'] });
      expect(sh(b, 'rev-parse', 'HEAD').trim()).toBe(head);
      expect(sh(b, 'status', '--porcelain')).toBe('');
      expect(readFileSync(join(b, 'shared.txt'), 'utf8')).toBe('one\nOURS\nthree\n');
    });
  }
});
