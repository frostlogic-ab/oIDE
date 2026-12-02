import { describe, expect, it } from 'vitest';
// @ts-expect-error plain ESM script without types (tools/test-stress.mjs)
import { compare, outcomes, parseArgs } from '../tools/test-stress.mjs';

/** `pnpm test:stress` (wiki testing.md): its options and how it decides a run was flaky. */
describe('test:stress', () => {
  it('reads its options; anything else goes to vitest', () => {
    expect(parseArgs([])).toEqual({ parallel: 2, rounds: 1, hog: 0, checkRun: true, vitestArgs: [] });
    expect(parseArgs(['--rounds', '5', '--hog', '8', '--parallel', '3', 'packages/git'])).toEqual({ parallel: 3, rounds: 5, hog: 8, checkRun: true, vitestArgs: ['packages/git'] });
    expect(parseArgs(['--plain']).checkRun).toBe(false);
    expect(parseArgs(['--', '--rounds', '2']).vitestArgs).toEqual(['--rounds', '2']);
    expect(() => parseArgs(['--rounds', 'many'])).toThrow(/whole number/);
  });

  it('lists failures, tests missing from a run and tests whose outcome differs', () => {
    const report = (files: Array<{ name: string; status?: string; tests: Array<[string, string]> }>) => ({
      testResults: files.map((f) => ({ name: f.name, status: f.status ?? 'passed', assertionResults: f.tests.map(([fullName, status]) => ({ fullName, status })) })),
    });
    const a = outcomes(report([{ name: 'x.test.ts', tests: [['one', 'passed'], ['two', 'passed']] }, { name: 'y.test.ts', tests: [['three', 'passed']] }]));
    const b = outcomes(report([{ name: 'x.test.ts', tests: [['one', 'passed'], ['two', 'failed']] }, { name: 'z.test.ts', status: 'failed', tests: [] }]));
    expect(compare([a, a])).toEqual({ failed: [], differ: [], total: 3 });
    const r = compare([a, b]);
    expect(r.failed).toEqual(['x.test.ts > two', 'z.test.ts > (file)']);
    expect(r.differ).toEqual(['x.test.ts > two', 'y.test.ts > three', 'z.test.ts > (file)']);
  });
});
