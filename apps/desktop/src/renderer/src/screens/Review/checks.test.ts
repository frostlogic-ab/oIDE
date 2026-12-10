import { describe, expect, it } from 'vitest';
import type { ChecksRun, ProjectScript } from '@oide/protocol';
import { checkIdFromName, checksRunLine, formatDuration, suggestChecks } from './checks';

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
});
