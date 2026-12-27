import { describe, expect, it } from 'vitest';
import type { ChecksRun, ProjectScript } from '@oide/protocol';
import { checkIdFromName, checksRunLine, formatDuration, rerunFilesErrors, slowCheckHint, suggestChecks } from './checks';

const run = (state: ChecksRun['state'], statuses: Array<ChecksRun['checks'][number]['status']>): ChecksRun => ({
  state,
  trigger: 'submit',
  startedAt: 1,
  checks: statuses.map((status, i) => ({ id: `c${i}`, name: `C${i}`, status })),
});

describe('measured checks helpers', () => {
  it('formats durations', () => {
    expect(formatDuration(400)).toBe('0.4 s');
    expect(formatDuration(12_400)).toBe('12.4 s');
    expect(formatDuration(59_990)).toBe('1 min 00 s');
    expect(formatDuration(185_000)).toBe('3 min 05 s');
  });

  it('writes the Wall tile line', () => {
    expect(checksRunLine(run('done', ['passed', 'passed', 'passed']))).toEqual({ text: 'oIDE checks: 3 of 3 passed', tone: 'ok' });
    expect(checksRunLine(run('done', ['passed', 'timed-out', 'passed'])).text).toBe('oIDE checks: 1 of 3 failed');
    expect(checksRunLine(run('done', ['failed', 'timed-out', 'passed'])).text).toBe('oIDE checks: 2 of 3 failed');
    expect(checksRunLine(run('queued', ['pending'])).text).toBe('oIDE checks: running…');
    expect(checksRunLine(run('running', ['passed', 'running'])).text).toBe('oIDE checks: running…');
    expect(checksRunLine(run('cancelled', ['passed', 'cancelled'])).text).toBe('oIDE checks: cancelled');
    // Overloaded machine: waiting for room, and failures that look like the machine.
    expect(checksRunLine({ ...run('queued', ['pending']), waiting: 'machine' }).text).toBe('Checks waiting for the machine');
    expect(checksRunLine({ ...run('queued', ['pending']), waiting: 'accept' })).toEqual({ text: 'Checks changed: accept them', tone: 'warn' });
    expect(checksRunLine({ ...run('queued', ['pending']), waiting: 'accept', firstAccept: true })).toEqual({ text: 'Checks not accepted yet: accept them', tone: 'warn' });
    expect(checksRunLine({ ...run('done', ['timed-out']), environment: 'timeout' }).text).toBe('oIDE checks: 1 of 1 failed · looks like the machine');
    // A flaky check (failed, then passed on the gate's rerun) counts as passed and is named.
    expect(checksRunLine(run('done', ['passed', 'flaky', 'passed']))).toEqual({ text: 'oIDE checks: 3 of 3 passed · 1 flaky', tone: 'ok' });
    expect(checksRunLine(run('done', ['failed', 'flaky'])).text).toBe('oIDE checks: 1 of 2 failed');
  });

  it('makes unique plain-word ids from names', () => {
    const taken = new Set(['tests']);
    expect(checkIdFromName('Type check (strict)', taken)).toBe('type-check-strict');
    expect(checkIdFromName('Tests', taken)).toBe('tests-2');
    expect(checkIdFromName('  --!!', taken)).toBe('check');
    expect(checkIdFromName('_unit_tests', taken)).toBe('unit_tests');
    const long = checkIdFromName('x'.repeat(60), new Set(['x'.repeat(40)]));
    expect(long).toMatch(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
    expect(long.endsWith('-2')).toBe(true);
  });

  it('suggests typecheck, lint, test and build from root scripts not already listed', () => {
    const script = (name: string, file = 'package.json'): ProjectScript => ({ id: `pnpm:${file}:${name}`, name, runner: 'pnpm', command: `pnpm run ${name}`, file });
    const scripts = [script('build'), script('dev'), script('test'), script('lint', 'packages/a/package.json'), script('typecheck')];
    expect(suggestChecks(scripts, [{ name: 'Unit', command: 'pnpm run test' }])).toEqual([
      { name: 'Typecheck', command: 'pnpm run typecheck' },
      { name: 'Build', command: 'pnpm run build' },
    ]);
  });

  it('suggests all of them for a project with no checks, never one already in the list by name or command', () => {
    const scripts = ['test', 'lint', 'typecheck'].map((name): ProjectScript => ({ id: `npm:package.json:${name}`, name, runner: 'npm', command: `npm run ${name}`, file: 'package.json' }));
    const all = suggestChecks(scripts, []);
    expect(all.map((c) => c.command)).toEqual(['npm run typecheck', 'npm run lint', 'npm run test']);
    // Add all, then ask again: nothing left.
    expect(suggestChecks(scripts, all)).toEqual([]);
    expect(suggestChecks(scripts, [{ name: ' LINT ', command: 'eslint .' }, { name: 'Unit', command: ' npm run test ' }]).map((c) => c.name)).toEqual(['Typecheck']);
    expect(suggestChecks([], [])).toEqual([]);
  });
});

describe('rerun of failing test files (Settings › Projects › Checks)', () => {
  it('rerunFilesErrors: both empty is none; else each field by the rules of ProjectCheckRerunFiles', () => {
    expect(rerunFilesErrors('', '  ')).toEqual({});
    expect(rerunFilesErrors('pnpm vitest run {files}', 'test-results/v.json')).toEqual({});
    expect(rerunFilesErrors('pnpm vitest run', 'r.json').command).toMatch(/^Must contain \{files\}/);
    expect(rerunFilesErrors('pnpm vitest run {files}', '').report).toBe('Enter the report file the check writes');
    expect(rerunFilesErrors('', 'r.json').command).toBe('Enter a command with {files}');
    expect(rerunFilesErrors('{files}', '../r.json').report).toBe('Must stay inside the worktree: no ..');
    expect(rerunFilesErrors('{files}', 'a/../r.json').report).toBe('Must stay inside the worktree: no ..');
    expect(rerunFilesErrors('{files}', 'r'.repeat(301)).report).toBe('At most 300 characters');
    expect(rerunFilesErrors('{files}', 'r'.repeat(300)).report).toBeUndefined();
    expect(rerunFilesErrors('{files}', '/abs/r.json').report).toMatch(/^A relative path inside the worktree/);
    expect(rerunFilesErrors('{files}', './r.json').report).toMatch(/^A relative path inside the worktree/);
    expect(rerunFilesErrors('{files}', 'has space.json').report).toMatch(/^A relative path inside the worktree/);
  });

  it('slowCheckHint: over a minute and no rerunFiles', () => {
    expect(slowCheckHint({}, 5 * 60_000)).toBe('A flaky test reruns this whole check (about 5 min)');
    expect(slowCheckHint({}, 60_000)).toBeUndefined();
    expect(slowCheckHint({}, undefined)).toBeUndefined();
    expect(slowCheckHint({ rerunFiles: { command: '{files}', report: 'r.json' } }, 5 * 60_000)).toBeUndefined();
  });
});
