import { describe, expect, it } from 'vitest';
import {
  BUILTIN_HUMAN_PATHS,
  UNREADABLE_PATH,
  humanPathPatternProblem,
  humanPathRules,
  matchChangedPaths,
  matchHumanPath,
  needsPerson,
  needsPersonFrom,
  needsPersonPathsText,
  normalizeRepoPath,
} from './human-paths.js';
import { ProjectConfig, Settings } from './settings.js';
import { AgentSummary } from './agent.js';

const builtIns = humanPathRules([], []);
const withProject = (...patterns: string[]) => humanPathRules([], patterns);
const hit = (path: string, rules = builtIns) => matchHumanPath(path, rules)?.pattern;

describe('built-ins', () => {
  it('cover the files that define checks and the agents own rules', () => {
    expect(hit('.oide/checks.json')).toBe('.oide/**');
    expect(hit('.claude/settings.json')).toBe('.claude/**');
    expect(hit('.mcp.json')).toBe('.mcp.json');
    expect(hit('.agents/rules.md')).toBe('.agents/**');
    expect(hit('.github/workflows/ci.yml')).toBe('.github/workflows/**');
    expect(hit('src/index.ts')).toBeUndefined();
    expect(hit('.github/CODEOWNERS')).toBeUndefined();
  });

  it('are anchored at the repo root (gitignore: a pattern with a slash)', () => {
    expect(hit('packages/a/.oide/config.json')).toBeUndefined();
    // `.mcp.json` has no slash: it matches at any depth, like gitignore.
    expect(hit('packages/a/.mcp.json')).toBe('.mcp.json');
  });

  it('always come first, whatever the lists say', () => {
    const rules = humanPathRules(['!.oide/**'], ['!.github/workflows/**', '']);
    expect(rules.map((r) => r.pattern)).toEqual([...BUILTIN_HUMAN_PATHS]);
    expect(hit('.oide/checks.json', rules)).toBe('.oide/**');
    expect(hit('.github/workflows/x.yml', rules)).toBe('.github/workflows/**');
  });
});

describe('globs', () => {
  const rules = withProject('src/billing/**');

  it('src/billing/** matches inside the folder only', () => {
    expect(hit('src/billing/x/y.ts', rules)).toBe('src/billing/**');
    expect(hit('src/billing/a.ts', rules)).toBe('src/billing/**');
    expect(hit('src/billing-ui/a.ts', rules)).toBeUndefined();
    expect(hit('lib/src/billing/a.ts', rules)).toBeUndefined();
  });

  it('compares case-insensitively', () => {
    expect(hit('SRC/Billing/a.ts', rules)).toBe('src/billing/**');
    expect(hit('src/billing/a.ts', withProject('SRC/BILLING/**'))).toBe('SRC/BILLING/**');
    expect(hit('.OIDE/Checks.json')).toBe('.oide/**');
  });

  it('reads gitignore forms', () => {
    expect(hit('db/migrations/001.sql', withProject('migrations/'))).toBe('migrations/');
    expect(hit('a/b/auth.ts', withProject('auth.ts'))).toBe('auth.ts');
    expect(hit('auth.ts', withProject('/auth.ts'))).toBe('/auth.ts');
    expect(hit('x/auth.ts', withProject('/auth.ts'))).toBeUndefined();
    expect(hit('src/auth/login.ts', withProject('src/auth'))).toBe('src/auth');
    expect(hit('src/a.sql', withProject('*.sql'))).toBe('*.sql');
    expect(hit('a/b/c/api.d.ts', withProject('**/api.d.ts'))).toBe('**/api.d.ts');
    expect(hit('api/v1/x.ts', withProject('api/v?/*.ts'))).toBe('api/v?/*.ts');
    expect(hit('api/v1/sub/x.ts', withProject('api/v?/*.ts'))).toBeUndefined();
    expect(hit('api/v1/x.ts', withProject('api/v[0-9]/**'))).toBe('api/v[0-9]/**');
    expect(hit('api/vx/x.ts', withProject('api/v[!0-9]/**'))).toBe('api/v[!0-9]/**');
    expect(hit('a/x/y/z/b.ts', withProject('a/**/b.ts'))).toBe('a/**/b.ts');
    expect(hit('a/b.ts', withProject('a/**/b.ts'))).toBe('a/**/b.ts');
    expect(hit('src\\billing\\a.ts', withProject('src\\billing\\**'))).toBe('src\\billing\\**');
  });

  it('stays fast on patterns built to backtrack', () => {
    const rules = withProject(`${'*a'.repeat(200)}b`, `${'**/'.repeat(100)}x`);
    const t = Date.now();
    expect(hit(`${'a'.repeat(4000)}`, rules)).toBeUndefined();
    expect(hit(`${'a/'.repeat(2000)}y`, rules)).toBeUndefined();
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('refuses patterns that would remove or cannot be read', () => {
    expect(humanPathPatternProblem('!src/**')).toMatch(/only add/);
    expect(humanPathPatternProblem('src/[a')).toMatch(/Unclosed/);
    expect(humanPathPatternProblem('  ')).toBeDefined();
    expect(humanPathPatternProblem('src/billing/**')).toBeUndefined();
  });
});

describe('odd paths fail towards a person', () => {
  it('normalizes what Windows and macOS fold', () => {
    expect(normalizeRepoPath('.\\.oide\\checks.json')).toEqual(['.oide', 'checks.json']);
    expect(normalizeRepoPath('src/../.oide/x')).toEqual(['.oide', 'x']);
    expect(normalizeRepoPath('.oide./x')).toEqual(['.oide', 'x']);
    expect(normalizeRepoPath('.oide  /x')).toEqual(['.oide', 'x']);
    expect(normalizeRepoPath('.mcp.json::$DATA')).toEqual(['.mcp.json']);
    expect(normalizeRepoPath('a//b/./c')).toEqual(['a', 'b', 'c']);
  });

  it('matches the folded forms', () => {
    expect(hit('.oide./checks.json')).toBe('.oide/**');
    expect(hit('src/../.oide/checks.json')).toBe('.oide/**');
    expect(hit('.Github\\Workflows\\ci.yml')).toBe('.github/workflows/**');
    expect(hit('.mcp.json:stream')).toBe('.mcp.json');
  });

  it('matches paths it cannot read safely', () => {
    for (const p of ['../outside.ts', '/etc/passwd', 'C:/x', '', 'GITHUB~1/workflows/x.yml', 'a/\0b', '...']) {
      expect(matchHumanPath(p, builtIns)).toMatchObject({ pattern: UNREADABLE_PATH, source: 'unreadable' });
    }
  });
});

describe('renames', () => {
  it('match on the old path and on the new path', () => {
    expect(matchChangedPaths([{ path: 'docs/checks.json', oldPath: '.oide/checks.json' }], builtIns)).toEqual([{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }]);
    expect(matchChangedPaths([{ path: '.oide/checks.json', oldPath: 'docs/checks.json' }], builtIns)).toEqual([{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }]);
    expect(matchChangedPaths([{ path: 'b.ts', oldPath: 'a.ts' }], builtIns)).toEqual([]);
  });

  it('adds each package.json the package.json rule caught once, after the path patterns', () => {
    const why = { kind: 'check-script' as const, name: 'test', check: 'Test' };
    const m = matchChangedPaths([{ path: 'package.json' }, { path: 'src/a.ts' }, { path: 'web/package.json' }], withProject('src/**', 'web/**'), [
      { path: 'package.json', why },
      { path: 'web/package.json', why },
    ]);
    expect(m).toEqual([
      { path: 'src/a.ts', pattern: 'src/**', source: 'project' },
      { path: 'web/package.json', pattern: 'web/**', source: 'project' },
      { path: 'package.json', pattern: 'package.json "test"', source: 'package-json', why },
    ]);
  });
});

describe('built-in paths for what a check runs besides package.json', () => {
  it('match lockfiles, package-manager settings and turbo at any depth', () => {
    for (const p of ['pnpm-lock.yaml', 'web/package-lock.json', 'yarn.lock', 'bun.lockb', '.npmrc', 'apps/x/.npmrc', '.yarnrc.yml', '.yarn/releases/yarn.cjs', '.pnp.cjs', '.pnpmfile.cjs', 'pnpm-workspace.yaml', 'packages/a/package.yaml', 'turbo.json', 'node_modules/.bin/vitest']) {
      expect(hit(p), p).toBeDefined();
    }
    for (const p of ['package.json', 'src/lock.ts', 'docs/npmrc.md']) expect(hit(p), p).toBeUndefined();
  });
});

describe('summary field and helper', () => {
  it('keeps at most five samples and the full count', () => {
    const matches = Array.from({ length: 8 }, (_, i) => ({ path: `.oide/${i}`, pattern: '.oide/**', source: 'built-in' as const }));
    const np = needsPersonFrom(matches, 10)!;
    expect(np.count).toBe(8);
    expect(np.sample).toHaveLength(5);
    expect(needsPersonFrom([], 10)).toBeUndefined();
    expect(needsPerson({ needsPerson: np })).toBe(true);
    expect(needsPerson({})).toBe(false);
    expect(needsPerson(undefined)).toBe(false);
  });

  it('parses on AgentSummary, Settings and ProjectConfig', () => {
    const np = needsPersonFrom([{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }], 1)!;
    expect(AgentSummary.parse({ id: 'a', projectId: 'p', title: 't', status: 'ready-for-review', mode: 'default', model: 'm', createdAt: 1, updatedAt: 1, needsPerson: np }).needsPerson).toEqual(np);
    expect(Settings.shape.permissions.parse({}).humanPaths).toEqual([]);
    // A repo file with odd entries keeps the good ones instead of failing the whole config.
    expect(ProjectConfig.parse({ humanPaths: ['src/billing/**', 3, null, '  db/** '] }).humanPaths).toEqual(['src/billing/**', 'db/**']);
  });
});

describe('needsPersonPathsText', () => {
  it('lists the sample, then how many more; a check that could not read the diff says so', () => {
    const m = (path: string) => ({ path, pattern: '.oide/**', source: 'built-in' as const });
    expect(needsPersonPathsText({ count: 1, sample: [m('.oide/checks.json')], submittedAt: 1 })).toBe('.oide/checks.json');
    expect(needsPersonPathsText({ count: 4, sample: [m('a'), m('b')], submittedAt: 1 })).toBe('a, b and 2 more');
    expect(needsPersonPathsText({ count: 1, sample: [{ path: '', pattern: UNREADABLE_PATH, source: 'unreadable' }], submittedAt: 1 })).toBe('paths oIDE could not check');
  });
});
