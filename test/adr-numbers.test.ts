import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error: a plain .mjs tool without types
import * as adrTool from '../tools/adr.mjs';

/** ADR numbers come from `pnpm adr:new`; `pnpm wiki:lint` refuses duplicates and broken references (ADR 0042). */
const tool = adrTool as {
  nextNumber: (...lists: string[][]) => number;
  createAdr: (o: { cwd: string; title: string; date?: string; fetch?: boolean }) => string;
  checkAdrs: (root?: string) => string[];
  GRANDFATHERED_DUPLICATES: Record<string, string[]>;
};

const tmp: string[] = [];
afterEach(() => {
  // On Windows a folder git just used can refuse deletion (EPERM) for a moment: retry, as testing.md asks.
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  vi.restoreAllMocks();
});

function dir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmp.push(d);
  return d;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
}

function adr(root: string, name: string, heading = `# ADR ${name.slice(0, 4)}: ${name}`): void {
  mkdirSync(join(root, 'docs', 'adr'), { recursive: true });
  writeFileSync(join(root, 'docs', 'adr', name), `${heading}\n\n- Status: accepted\n`);
}

function commitAdr(repo: string, name: string): void {
  adr(repo, name);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', `add ${name}`);
}

describe('pnpm adr:new', () => {
  it('takes the highest number seen anywhere, plus one', () => {
    expect(tool.nextNumber([], [])).toBe(1);
    expect(tool.nextNumber(['0001-a.md', '0041-b.md'], ['0040-c.md', 'README.md'])).toBe(42);
  });

  it('picks the next number even when main took the previous one after the branch started', () => {
    const origin = dir('oide-adr-origin-');
    git(origin, 'init', '-q', '-b', 'main');
    commitAdr(origin, '0001-first.md');

    const work = join(dir('oide-adr-work-'), 'repo');
    git(tmpdir(), 'clone', '-q', origin, work);
    git(work, 'switch', '-q', '-c', 'oide/feature');
    // Another branch lands 0002 on main after this one started: only origin knows about it.
    commitAdr(origin, '0002-landed-meanwhile.md');

    const file = tool.createAdr({ cwd: work, title: 'Next decision: numbers', date: '2026-12-02' });
    expect(basename(file)).toBe('0003-next-decision-numbers.md');
    expect(readFileSync(file, 'utf8')).toMatch(/^# ADR 0003: Next decision: numbers\n\n- Status: accepted\n- Date: 2026-12-02\n/);
    expect(readFileSync(file, 'utf8')).toContain('## Consequences');
  });

  it('skips numbers held by other local branches and by the working tree', () => {
    const repo = dir('oide-adr-local-');
    git(repo, 'init', '-q', '-b', 'main');
    commitAdr(repo, '0001-first.md');
    git(repo, 'switch', '-q', '-c', 'oide/other-agent');
    commitAdr(repo, '0002-unmerged-on-another-branch.md');
    git(repo, 'switch', '-q', 'main');
    adr(repo, '0003-uncommitted-here.md');

    vi.spyOn(console, 'warn').mockImplementation(() => {}); // no origin to fetch
    const file = tool.createAdr({ cwd: repo, title: 'Mine', date: '2026-12-02' });
    expect(basename(file)).toBe('0004-mine.md');
    const second = tool.createAdr({ cwd: repo, title: 'Mine', date: '2026-12-02', fetch: false });
    expect(basename(second)).toBe('0005-mine.md');
  });

  it('refuses an empty title', () => {
    expect(() => tool.createAdr({ cwd: dir('oide-adr-empty-'), title: '  ', fetch: false })).toThrow(/usage/);
  });
});

describe('ADR check (pnpm wiki:lint)', () => {
  it('passes on this repository', () => {
    expect(tool.checkAdrs()).toEqual([]);
  });

  it('fails on two files with the same number', () => {
    const root = dir('oide-adr-dup-');
    adr(root, '0001-a.md');
    adr(root, '0002-measured-checks.md');
    adr(root, '0002-paths-that-always-need-a-person.md');
    const problems = tool.checkAdrs(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/number 0002 is used by 0002-measured-checks\.md and 0002-paths-that-always-need-a-person\.md/);
  });

  it('allows only the frozen historic duplicates, exactly as they are', () => {
    const root = dir('oide-adr-old-');
    for (const name of tool.GRANDFATHERED_DUPLICATES['0019']!) adr(root, name);
    expect(tool.checkAdrs(root)).toEqual([]);
    adr(root, '0019-a-third-one.md');
    expect(tool.checkAdrs(root).join('\n')).toMatch(/number 0019 is used by/);
  });

  it('fails on a heading that does not match the file, and on a bad file name', () => {
    const root = dir('oide-adr-head-');
    adr(root, '0001-a.md', '# ADR 0003: A');
    adr(root, '0003-b.md', '# B');
    adr(root, 'draft.md');
    expect(tool.checkAdrs(root)).toEqual([
      'docs/adr/0001-a.md: heading says ADR 0003 but the file is 0001',
      'docs/adr/0003-b.md: the first line must read "# ADR 0003: <title>"',
      'docs/adr/draft.md: file name must be NNNN-<lowercase-slug>.md (create ADRs with pnpm adr:new "<title>")',
    ]);
  });

  it('fails on references to a missing ADR or a link whose number does not match its file', () => {
    const root = dir('oide-adr-refs-');
    adr(root, '0001-a.md');
    adr(root, '0002-b.md');
    mkdirSync(join(root, 'docs', 'wiki', 'pages'), { recursive: true });
    writeFileSync(
      join(root, 'docs', 'wiki', 'pages', 'p.md'),
      [
        'Fine: ADR 0001, [ADR 0002](../../adr/0002-b.md#context), [the b decision](../../adr/0002-b.md).',
        'Missing: ADR 0007.',
        'Wrong: [ADR 0001](../../adr/0002-b.md) and [ADR 0002](../../adr/0002-renamed.md).',
        'Site: [ADR 0001](https://github.com/o/r/blob/main/docs/adr/0009-gone.md).',
      ].join('\n'),
    );
    writeFileSync(join(root, 'CLAUDE.md'), 'Per ADR 0003.\n');
    expect(tool.checkAdrs(root).sort()).toEqual(
      [
        'CLAUDE.md:1: ADR 0003 does not exist in docs/adr/',
        'docs/wiki/pages/p.md:2: ADR 0007 does not exist in docs/adr/',
        'docs/wiki/pages/p.md:3: link says ADR 0001 but points at 0002-b.md',
        'docs/wiki/pages/p.md:3: link to ../../adr/0002-renamed.md, which does not exist',
        'docs/wiki/pages/p.md:4: link to https://github.com/o/r/blob/main/docs/adr/0009-gone.md, which does not exist',
        'docs/wiki/pages/p.md:4: link says ADR 0001 but points at 0009-gone.md',
      ].sort(),
    );
  });

  it('ignores the immutable raw sources', () => {
    const root = dir('oide-adr-raw-');
    adr(root, '0001-a.md');
    mkdirSync(join(root, 'docs', 'wiki', 'raw'), { recursive: true });
    writeFileSync(join(root, 'docs', 'wiki', 'raw', 'brief.md'), 'ADR 0099\n');
    expect(tool.checkAdrs(root)).toEqual([]);
    expect(readdirSync(join(root, 'docs', 'adr'))).toEqual(['0001-a.md']);
  });
});
