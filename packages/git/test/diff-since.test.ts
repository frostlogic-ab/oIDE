import { afterAll, describe, expect, it } from 'vitest';
import { diffSince } from '../src/index.js';
import { cleanup, commitAll, makeRepo, sh, write } from './helpers.js';

afterAll(cleanup);

describe('diffSince (a follow-up review, ADR 0034)', () => {
  it('is the committed change from an ancestor to HEAD', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');
    const reviewed = commitAll(repo, 'feature');
    write(repo, 'a.txt', 'three\n');
    write(repo, 'b.txt', 'new\n');
    commitAll(repo, 'fix');
    // Uncommitted work is not part of it: oIDE commits it before a review.
    write(repo, 'c.txt', 'pending\n');
    const d = await diffSince(repo, reviewed);
    expect(d).toContain('diff --git a/a.txt b/a.txt');
    expect(d).toContain('-two');
    expect(d).toContain('+three');
    expect(d).toContain('b/b.txt');
    expect(d).not.toContain('c.txt');
  });

  it('is empty when nothing was committed since', async () => {
    const repo = makeRepo();
    const head = sh(repo, 'rev-parse', 'HEAD').trim();
    expect(await diffSince(repo, head)).toBe('');
  });

  it('is undefined for a commit that is no longer an ancestor, an unknown commit or no commit id', async () => {
    const repo = makeRepo({ 'a.txt': 'one\n' });
    write(repo, 'a.txt', 'two\n');
    const reviewed = commitAll(repo, 'feature');
    // The branch was rewritten: the reviewed commit is gone from its history.
    sh(repo, 'reset', '-q', '--hard', 'HEAD~1');
    write(repo, 'a.txt', 'other\n');
    commitAll(repo, 'rewritten');
    expect(await diffSince(repo, reviewed)).toBeUndefined();
    expect(await diffSince(repo, 'f'.repeat(40))).toBeUndefined();
    expect(await diffSince(repo, '--output=x')).toBeUndefined();
  });
});
