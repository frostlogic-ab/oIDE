import { describe, expect, it } from 'vitest';
import type { LspDiagnostic } from '@oide/protocol';
import { GOAL_MAX_PROBLEMS, problemsGoal, sortProblems, worstSeverity } from './problems';

const diag = (line: number, character: number, severity: 1 | 2 | 3 | 4, message: string, extra: Partial<LspDiagnostic> = {}): LspDiagnostic => ({
  range: { start: { line, character }, end: { line, character: character + 4 } },
  severity,
  message,
  ...extra,
});

describe('problemsGoal', () => {
  it('one problem: where it is, who reports it, its message quoted, and the steps', () => {
    const goal = problemsGoal('eslint.config.js', [
      diag(6, 15, 4, "The signature '(...configs: InfiniteDepthConfigWithExtends[]): ConfigArray' of 'tseslint.config' is deprecated.", { source: 'typescript', code: '6387' }),
    ]);
    expect(goal.split('\n').slice(0, 3)).toEqual([
      'Fix this hint in eslint.config.js at line 7, column 16, reported by the language server (typescript 6387):',
      '',
      "> The signature '(...configs: InfiniteDepthConfigWithExtends[]): ConfigArray' of 'tseslint.config' is deprecated.",
    ]);
    expect(goal).toContain('Fix the cause rather than silencing the check');
    expect(goal).toContain("Run the project's typecheck, tests and lint");
    expect(goal).toContain('say what caused the problem');
  });

  it('several: errors first, every line of a message quoted, no source when the server gives none', () => {
    const goal = problemsGoal('src/a.ts', [diag(9, 0, 2, 'Unused x'), diag(2, 4, 1, 'Type A\nis not B')]);
    expect(goal).toContain('Fix these 2 problems the language server reports in src/a.ts:');
    expect(goal).toContain('- Error at line 3, column 5:\n\n  > Type A\n  > is not B');
    expect(goal.indexOf('Type A')).toBeLessThan(goal.indexOf('Unused x'));
    expect(goal).toContain('say what caused each problem');
  });

  it('caps the list and very long messages', () => {
    const many = Array.from({ length: GOAL_MAX_PROBLEMS + 5 }, (_, i) => diag(i, 0, 2, `w${i}`));
    const goal = problemsGoal('a.ts', many);
    expect(goal).toContain(`Fix these ${GOAL_MAX_PROBLEMS + 5} problems`);
    expect(goal).toContain('…and 5 more');
    expect(goal).not.toContain(`w${GOAL_MAX_PROBLEMS}\n`);
    expect(problemsGoal('a.ts', [diag(0, 0, 1, 'x'.repeat(5000))]).length).toBeLessThan(2000);
  });
});

describe('sortProblems / worstSeverity', () => {
  it('sorts by severity then position; the worst is the lowest severity number', () => {
    const list = [diag(5, 0, 3, 'c'), diag(1, 2, 1, 'b'), diag(1, 0, 1, 'a')];
    expect(sortProblems(list).map((d) => d.message)).toEqual(['a', 'b', 'c']);
    expect(worstSeverity(list)).toBe('error');
    expect(worstSeverity([diag(0, 0, 4, 'h'), diag(0, 0, 2, 'w')])).toBe('warning');
  });
});
