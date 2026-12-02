import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectCheck } from '@oide/protocol';
import { failingFiles, filesToRerun, parseFailingFiles, readReport, rerunCommand } from './check-report.js';

const dirs: string[] = [];
function temp(): string {
  const d = mkdtempSync(join(tmpdir(), 'oide-report-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
function touch(root: string, ...files: string[]): void {
  for (const f of files) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), '');
  }
}

describe('parseFailingFiles', () => {
  it('reads the failed files of a Vitest (or Jest) JSON report', () => {
    const report = {
      numFailedTestSuites: 2,
      testResults: [
        { name: '/w/a.test.ts', status: 'failed', assertionResults: [{ status: 'failed' }] },
        { name: '/w/b.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] },
        { name: '/w/c.test.ts', status: 'failed', assertionResults: [] },
        { name: '/w/d.test.ts', status: 'skipped' },
      ],
    };
    expect(parseFailingFiles(JSON.stringify(report))).toEqual(['/w/a.test.ts', '/w/c.test.ts']);
    expect(parseFailingFiles('\uFEFF' + JSON.stringify({ testResults: [] }))).toEqual([]);
  });

  it('refuses JSON it does not understand', () => {
    expect(parseFailingFiles('{"testResults": [')).toBeUndefined();
    expect(parseFailingFiles('{"results": []}')).toBeUndefined();
    expect(parseFailingFiles(JSON.stringify({ testResults: [{ status: 'failed' }] }))).toBeUndefined();
    expect(parseFailingFiles(JSON.stringify({ testResults: [{ name: 'a', status: 'weird' }] }))).toBeUndefined();
    expect(parseFailingFiles('PASS everything')).toBeUndefined();
    expect(parseFailingFiles('')).toBeUndefined();
  });

  it('reads the failing files of a JUnit report: test cases with a failure or error, and suites that failed to load', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="5" failures="2" errors="1">
  <testsuite name="packages/a/a.test.ts" tests="2" failures="1" errors="0">
    <testcase classname="packages/a/a.test.ts" name="works" time="0.1"></testcase>
    <testcase classname="packages/a/a.test.ts" name="breaks &amp; says so" time="0.2">
      <failure message="expected 1 to be 2" type="AssertionError">AssertionError: expected 1 to be 2</failure>
    </testcase>
  </testsuite>
  <testsuite name="packages/b/b.test.ts" tests="1" failures="0" errors="0">
    <testcase classname="packages/b/b.test.ts" name="fine" time="0.1"/>
  </testsuite>
  <testsuite name="Suite title" file="packages/c/c.test.ts" tests="1" failures="0" errors="1">
    <testcase name="boom" file="packages/c/c.test.ts"><error message="x"/></testcase>
  </testsuite>
  <testsuite name="packages/d/d.test.ts" tests="0" failures="0" errors="1">
  </testsuite>
</testsuites>`;
    expect(parseFailingFiles(xml)).toEqual(['packages/a/a.test.ts', 'packages/c/c.test.ts', 'packages/d/d.test.ts']);
    expect(parseFailingFiles('<testsuites></testsuites>')).toEqual([]);
    expect(parseFailingFiles('<html></html>')).toBeUndefined();
    expect(parseFailingFiles('<testsuites><testsuite tests="1" failures="1"></testsuite></testsuites>')).toBeUndefined();
  });
});

describe('failingFiles and readReport', () => {
  it('returns safe paths relative to the worktree, absolute or relative in the report, without duplicates', async () => {
    const w = temp();
    touch(w, 'packages/a/src/a.test.ts', 'apps/desktop/src/b.test.tsx', 'test/@scope/c+d.test.ts');
    expect(await failingFiles(w, [join(w, 'packages/a/src/a.test.ts'), 'apps/desktop/src/b.test.tsx', 'packages/a/src/a.test.ts', 'test/@scope/c+d.test.ts'])).toEqual([
      'packages/a/src/a.test.ts',
      'apps/desktop/src/b.test.tsx',
      'test/@scope/c+d.test.ts',
    ]);
  });

  it('refuses (whole-check rerun) when any file is missing, outside the worktree, a folder, unsafe for a shell line, or too many', async () => {
    const w = temp();
    const outside = temp();
    touch(w, 'a.test.ts', 'a b.test.ts', 'a;rm.test.ts', '-x.test.ts', 'dir/x.ts');
    touch(outside, 'o.test.ts');
    expect(await failingFiles(w, [])).toBeUndefined();
    expect(await failingFiles(w, ['a.test.ts', 'missing.test.ts'])).toBeUndefined();
    expect(await failingFiles(w, [join(outside, 'o.test.ts')])).toBeUndefined();
    expect(await failingFiles(w, ['../' + outside.split(/[\\/]/).pop() + '/o.test.ts'])).toBeUndefined();
    expect(await failingFiles(w, ['dir'])).toBeUndefined();
    expect(await failingFiles(w, ['a b.test.ts'])).toBeUndefined();
    expect(await failingFiles(w, ['a;rm.test.ts'])).toBeUndefined();
    expect(await failingFiles(w, ['-x.test.ts'])).toBeUndefined();
    const many = Array.from({ length: 11 }, (_, i) => `t${i}.test.ts`);
    touch(w, ...many);
    expect(await failingFiles(w, many.slice(0, 10))).toHaveLength(10);
    expect(await failingFiles(w, many)).toBeUndefined();
  });

  it('reads a report only when it is a plain file inside the worktree', async () => {
    const w = temp();
    const outside = temp();
    touch(w, 'test-results/r.json', 'a.test.ts');
    writeFileSync(join(w, 'test-results/r.json'), JSON.stringify({ testResults: [{ name: 'a.test.ts', status: 'failed' }] }));
    expect(await filesToRerun(w, 'test-results/r.json')).toEqual(['a.test.ts']);
    expect(await readReport(w, 'test-results/none.json')).toBeUndefined();
    expect(await readReport(w, 'test-results')).toBeUndefined();
    writeFileSync(join(outside, 'secret.json'), JSON.stringify({ testResults: [] }));
    let linked = true;
    try {
      symlinkSync(join(outside, 'secret.json'), join(w, 'test-results/link.json'), 'file');
    } catch {
      linked = false; // Windows without the symlink right.
    }
    if (linked) expect(await readReport(w, 'test-results/link.json')).toBeUndefined();
  });
});

describe('rerunCommand and the rerunFiles schema', () => {
  it('puts the file where {files} is', () => {
    expect(rerunCommand('pnpm vitest run {files}', 'a/b.test.ts')).toBe('pnpm vitest run a/b.test.ts');
    expect(rerunCommand('x {files} && y {files}', 'f.ts')).toBe('x f.ts && y f.ts');
  });

  it('accepts a command with {files} and a plain relative report path only', () => {
    const base = { id: 'test', name: 'Test', command: 'pnpm test' };
    const ok = (rerunFiles: unknown) => ProjectCheck.safeParse({ ...base, rerunFiles }).success;
    expect(ok({ command: 'pnpm vitest run {files}', report: 'test-results/oide-check-test.json' })).toBe(true);
    expect(ok(undefined)).toBe(true);
    expect(ok({ command: 'pnpm vitest run', report: 'r.json' })).toBe(false);
    expect(ok({ command: 'pnpm vitest run {files}\nrm -rf /', report: 'r.json' })).toBe(false);
    for (const report of ['/etc/r.json', '../r.json', 'a/../r.json', './r.json', 'C:\\r.json', 'a b.json', 'a//b.json', '']) expect(ok({ command: 'x {files}', report })).toBe(false);
  });
});
