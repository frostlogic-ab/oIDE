import { describe, expect, it } from 'vitest';
import { asRepoPath, cardFiles, foldPath, overlappingFiles, pathsOverlap, pickLeastOverlapping } from './card-files.js';

describe('cardFiles', () => {
  it('finds backticked repo paths and ignores code like `git merge` or `pnpm test`', () => {
    const body = [
      'In `apps/desktop/src/main/services/autopilot.ts` (`startNext`), call `packages/git/src/overlaps.ts`.',
      'Both say change `git.ts`; also `src/a.ts:42` and `./docs/wiki/index.md`.',
      'Run `git merge main`, then `pnpm test` and `pnpm typecheck`; set `reordered: boolean`; see `@oide/git`.',
      'Not paths: `main`, `origin/main`, `1.4.0`, `e.g.`, `changedFiles`, `https://example.com/a.ts`, `node:sqlite`, `../outside.ts`.',
    ].join('\n');
    expect(cardFiles(body, false)).toEqual([
      'apps/desktop/src/main/services/autopilot.ts',
      'packages/git/src/overlaps.ts',
      'git.ts',
      'src/a.ts',
      'docs/wiki/index.md',
    ]);
  });

  it('ignores fenced code blocks, keeps directories and dot-folder files, dedupes, and case-folds when asked', () => {
    const body = 'Change `Src/X.ts` and `src/x.ts`.\n```sh\nedit `src/fenced.ts`\n```\nUnder `packages/git/`; `.oide/setup`.';
    expect(cardFiles(body, true)).toEqual(['src/x.ts', 'packages/git/', '.oide/setup']);
    expect(cardFiles(body, false)).toEqual(['Src/X.ts', 'src/x.ts', 'packages/git/', '.oide/setup']);
    expect(cardFiles('', true)).toEqual([]);
    expect(cardFiles(undefined, true)).toEqual([]);
  });

  it('asRepoPath: Windows separators become forward slashes; absolute paths and flags are not repo paths', () => {
    expect(asRepoPath('src\\a.ts')).toBe('src/a.ts');
    expect(asRepoPath('/etc/hosts')).toBeUndefined();
    expect(asRepoPath('--fix')).toBeUndefined();
    expect(asRepoPath('foo()')).toBeUndefined();
  });

  it('foldPath folds like cardFiles', () => {
    expect(foldPath('Apps\\Desktop/A.ts', true)).toBe('apps/desktop/a.ts');
    expect(foldPath('Apps/A.ts', false)).toBe('Apps/A.ts');
  });
});

describe('pathsOverlap', () => {
  it('equal, a shorter form on a folder boundary, or a directory holding the file', () => {
    expect(pathsOverlap('src/x.ts', 'src/x.ts')).toBe(true);
    expect(pathsOverlap('git.ts', 'packages/git/src/git.ts')).toBe(true);
    expect(pathsOverlap('apps/desktop/src/a.ts', 'src/a.ts')).toBe(true);
    expect(pathsOverlap('packages/git/', 'packages/git/src/git.ts')).toBe(true);
    expect(pathsOverlap('src/x.ts', 'src/y.ts')).toBe(false);
    expect(pathsOverlap('it.ts', 'packages/git/src/git.ts')).toBe(false);
    expect(overlappingFiles(['src/y.ts', 'git.ts'], ['packages/git/src/git.ts'])).toEqual(['git.ts']);
    expect(overlappingFiles([], ['a.ts'])).toEqual([]);
  });
});

describe('pickLeastOverlapping', () => {
  interface C {
    id: string;
    p: number;
    files: string[];
  }
  const pick = (cards: C[], busy: string[]) => pickLeastOverlapping(cards, { rank: (c) => c.p, files: (c) => c.files, busy });

  it('two P1 cards name src/x.ts, a third src/y.ts; with src/x.ts busy the src/y.ts card goes first', () => {
    const cards: C[] = [
      { id: 'x2', p: 1, files: ['src/x.ts'] },
      { id: 'y', p: 1, files: ['src/y.ts'] },
    ];
    const r = pick(cards, ['src/x.ts'])!;
    expect(r.pick.id).toBe('y');
    expect(r.reordered).toBe(true);
    expect(r.passed).toEqual([{ card: cards[0], files: ['src/x.ts'] }]);
  });

  it('never skips a higher priority: an overlapping P0 starts before a P1 that does not overlap', () => {
    const r = pick([{ id: 'p0', p: 0, files: ['src/x.ts'] }, { id: 'p1', p: 1, files: ['src/y.ts'] }], ['src/x.ts'])!;
    expect(r).toEqual({ pick: expect.objectContaining({ id: 'p0' }), reordered: false, passed: [] });
  });

  it('every card overlaps: the first starts; a card naming no files never overlaps; nothing busy: the first', () => {
    expect(pick([{ id: 'a', p: 1, files: ['src/x.ts'] }, { id: 'b', p: 1, files: ['x.ts'] }], ['src/x.ts'])!.pick.id).toBe('a');
    expect(pick([{ id: 'a', p: 1, files: ['src/x.ts'] }, { id: 'b', p: 1, files: [] }], ['src/x.ts'])!.pick.id).toBe('b');
    expect(pick([{ id: 'a', p: 1, files: ['src/x.ts'] }, { id: 'b', p: 1, files: [] }], [])!).toMatchObject({ pick: { id: 'a' }, reordered: false });
    expect(pick([], ['src/x.ts'])).toBeUndefined();
  });
});
