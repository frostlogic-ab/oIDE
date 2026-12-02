import { describe, expect, it, vi } from 'vitest';
import { AgentSummary, UNREADABLE_PATH, needsPerson, type ChangedPath, type NeedsPerson, type PackageJsonChange } from '@oide/protocol';
import { HumanPathsService, type HumanPathsDeps } from './human-paths.js';

const PROJECT = { path: '/repo', trusted: true };

function summary(over: Partial<AgentSummary> = {}): AgentSummary {
  return AgentSummary.parse({
    id: 'a1',
    projectId: 'p1',
    title: 't',
    status: 'ready-for-review',
    mode: 'default',
    model: 'm',
    worktreePath: '/wt/a1',
    baseRef: 'main',
    review: { agentId: 'a1', summary: 'done', checks: [{ name: 'pnpm test', status: 'passed' }], submittedAt: 100 },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });
}

function setup(files: ChangedPath[], over: Partial<HumanPathsDeps> = {}) {
  const set = vi.fn<(id: string, info: NeedsPerson | undefined) => void>();
  const track = vi.fn();
  const changes = vi.fn(async () => ({ files, packageJsons: [] as PackageJsonChange[], context: undefined }));
  const svc = new HumanPathsService({
    project: () => PROJECT,
    globalPatterns: () => [],
    projectPatterns: async () => [],
    checkCommands: async () => [{ check: 'Test', command: 'pnpm test' }],
    changes,
    set,
    track,
    ...over,
  });
  return { svc, set, track, changes };
}

describe('HumanPathsService', () => {
  it('verdictFor waits for the check of this submission (the verification gate asks before Verified, ADR 0036)', async () => {
    const { svc, changes } = setup([{ path: '.oide/checks.json' }]);
    expect(await svc.verdictFor(summary())).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    // The same submission again: answered from the running or finished check, not a new one.
    svc.observe(summary());
    expect(await svc.verdictFor(summary())).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    const clean = setup([{ path: 'src/a.ts' }]);
    expect(await clean.svc.verdictFor(summary())).toBe(false);
    // Nothing submitted: nothing to say.
    expect(await clean.svc.verdictFor(summary({ review: undefined }))).toBe(false);
  });

  it('a diff touching .oide/checks.json needs a person even when the checks passed', async () => {
    const { svc, set } = setup([{ path: '.oide/checks.json' }, { path: 'src/a.ts' }]);
    const np = await svc.check(summary(), 100);
    expect(np).toEqual({ count: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' }], submittedAt: 100 });
    expect(set).toHaveBeenCalledWith('a1', np);
    expect(needsPerson({ needsPerson: np })).toBe(true);
  });

  it('uses the global and the project patterns', async () => {
    const { svc } = setup([{ path: 'SRC/Billing/a.ts' }, { path: 'db/migrations/1.sql' }, { path: 'src/billing-ui/a.ts' }], {
      globalPatterns: () => ['migrations/'],
      projectPatterns: async () => ['src/billing/**'],
    });
    const np = await svc.check(summary(), 100);
    expect(np?.sample).toEqual([
      { path: 'SRC/Billing/a.ts', pattern: 'src/billing/**', source: 'project' },
      { path: 'db/migrations/1.sql', pattern: 'migrations/', source: 'global' },
    ]);
  });

  it('a project list cannot remove a built-in', async () => {
    const { svc } = setup([{ path: '.github/workflows/ci.yml' }], { projectPatterns: async () => ['!.github/workflows/**'] });
    expect((await svc.check(summary(), 100))?.sample[0]?.pattern).toBe('.github/workflows/**');
  });

  describe('package.json (ADR 0035 amendment 2026-12-02)', () => {
    const pkg = (scripts: Record<string, string>, extra: object = {}) => JSON.stringify({ name: 'x', scripts, ...extra });
    const BASE = { test: 'vitest run', lint: 'eslint .' };
    const withPkg = (head: string, over: Partial<HumanPathsDeps> = {}) =>
      setup([], {
        changes: async () => ({ files: [{ path: 'package.json' }], packageJsons: [{ path: 'package.json', base: pkg(BASE), head }], context: { manifests: [], turbo: [] } }),
        ...over,
      });

    it('adding a script no check uses does not need a person', async () => {
      const { svc, set } = withPkg(pkg({ ...BASE, 'test:stress': 'node x' }));
      expect(await svc.check(summary(), 100)).toBeUndefined();
      expect(set).toHaveBeenCalledWith('a1', undefined);
    });

    it('changing the script behind a check needs a person, and says which check', async () => {
      const { svc } = withPkg(pkg({ ...BASE, test: 'true' }));
      expect((await svc.check(summary(), 100))?.sample).toEqual([
        { path: 'package.json', pattern: 'package.json "test"', source: 'package-json', why: { kind: 'check-script', name: 'test', check: 'Test' } },
      ]);
    });

    it('a lifecycle script or a dependency needs a person', async () => {
      expect((await withPkg(pkg({ ...BASE, postinstall: 'node x' })).svc.check(summary(), 100))?.sample[0]?.why?.kind).toBe('lifecycle');
      expect((await withPkg(pkg(BASE, { dependencies: { a: '1' } })).svc.check(summary(), 100))?.sample[0]?.why?.kind).toBe('dependencies');
    });

    it('with no accepted check list, every script change needs a person', async () => {
      const { svc } = withPkg(pkg({ ...BASE, 'test:stress': 'node x' }), { checkCommands: async () => undefined });
      expect((await svc.check(summary(), 100))?.sample[0]?.why).toEqual({ kind: 'unknown-checks', name: 'test:stress' });
    });

    it('reports scripts and dependencies to telemetry as booleans only', async () => {
      const { svc, track } = withPkg(pkg({ ...BASE, test: 'true' }, { devDependencies: { secret: '1' } }));
      await svc.check(summary(), 100);
      expect(track).toHaveBeenCalledWith('needs_person_flagged', { files: '1', built_in: false, global: false, project: false, scripts: true, dependencies: false, unreadable: false });
      expect(JSON.stringify(track.mock.calls)).not.toMatch(/secret|test/);
    });
  });

  it('clears the field when nothing matches', async () => {
    const { svc, set, track } = setup([{ path: 'src/a.ts' }]);
    expect(await svc.check(summary(), 100)).toBeUndefined();
    expect(set).toHaveBeenCalledWith('a1', undefined);
    expect(track).not.toHaveBeenCalled();
  });

  it('fails towards a person when the diff or the project config cannot be read', async () => {
    const broken = setup([], { changes: async () => Promise.reject(new Error('git failed')) });
    expect((await broken.svc.check(summary(), 100))?.sample).toEqual([{ path: '', pattern: UNREADABLE_PATH, source: 'unreadable' }]);
    const badConfig = setup([{ path: 'src/a.ts' }], { projectPatterns: async () => Promise.reject(new Error('.oide/config.json: bad JSON')) });
    expect((await badConfig.svc.check(summary(), 100))?.count).toBe(1);
  });

  it('checks once per submission, from the summaries main publishes', async () => {
    const { svc, changes } = setup([{ path: '.oide/x' }]);
    svc.observe(summary());
    svc.observe(summary());
    await vi.waitFor(() => expect(changes).toHaveBeenCalledTimes(1));
    svc.observe(summary({ review: { agentId: 'a1', summary: 'again', checks: [], submittedAt: 200 } }));
    await vi.waitFor(() => expect(changes).toHaveBeenCalledTimes(2));
    // Already computed for this submission (e.g. after a restart): not checked again.
    const np: NeedsPerson = { count: 1, sample: [{ path: '.oide/x', pattern: '.oide/**', source: 'built-in' }], submittedAt: 300 };
    svc.observe(summary({ review: { agentId: 'a1', summary: 'x', checks: [], submittedAt: 300 }, needsPerson: np }));
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('skips agents with no worktree of their own, and reviewer agents', async () => {
    const { svc, changes, set } = setup([{ path: '.oide/x' }]);
    svc.observe(summary({ worktreePath: undefined }));
    svc.observe(summary({ id: 'rev', reviewOf: 'a1' }));
    expect(await svc.check(summary({ worktreePath: '/repo' }), 100)).toBeUndefined();
    expect(changes).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('reports kinds and a count bucket to telemetry, never a path or a pattern', async () => {
    const { svc, track } = setup([{ path: '.oide/checks.json' }], { projectPatterns: async () => ['src/secret-billing/**'] });
    await svc.check(summary(), 100);
    expect(track).toHaveBeenCalledWith('needs_person_flagged', { files: '1', built_in: true, global: false, project: false, scripts: false, dependencies: false, unreadable: false });
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/oide|secret/);
  });
});
