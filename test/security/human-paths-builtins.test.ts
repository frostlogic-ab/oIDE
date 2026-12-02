import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AgentSummary, BUILTIN_HUMAN_PATHS, Commands, ProjectConfig, Settings, humanPathRules } from '../../packages/protocol/src/index.js';
import { readOideFile } from '../../packages/store/src/oide-files.js';
import { HumanPathsService } from '../../apps/desktop/src/main/services/human-paths.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from '../../packages/git/test/helpers.js';

afterAll(cleanup);

/**
 * Paths that always need a person (ADR 0035): the built-ins hold whatever a repo's config says. A
 * repo file can only add patterns; it cannot remove a built-in or a global one, and an agent cannot
 * weaken the list from its own worktree (the project's list is read from the main checkout).
 */
describe('human paths: built-ins cannot be removed', () => {
  it('negations and empty lists in any list leave the built-ins first and whole', () => {
    const rules = humanPathRules(['!.oide/**', '!**'], ['!.github/workflows/**', '!.claude/**', '#.mcp.json']);
    expect(rules.map((r) => r.pattern)).toEqual([...BUILTIN_HUMAN_PATHS]);
  });

  it('Settings and the IPC refuse a negated pattern', () => {
    expect(() => Settings.shape.permissions.parse({ humanPaths: ['!.oide/**'] })).toThrow();
    const save = Commands['settings.saveProjectConfig'];
    expect(save.input.safeParse({ projectId: 'p', humanPaths: ['!.oide/**'] }).success).toBe(false);
    expect(save.input.safeParse({ projectId: 'p', humanPaths: ['src/billing/**'] }).success).toBe(true);
  });

  it('.oide/config.json cannot carry the built-ins away (no field removes them)', () => {
    const c = ProjectConfig.parse({ humanPaths: [], builtInHumanPaths: [], removeHumanPaths: ['.oide/**'] });
    expect(humanPathRules([], c.humanPaths).map((r) => r.pattern)).toEqual([...BUILTIN_HUMAN_PATHS]);
  });

  it('an agent that rewrites the checks and the project list in its worktree still needs a person', async () => {
    const repo = makeRepo({
      '.oide/config.json': `${JSON.stringify({ version: 1, humanPaths: ['src/billing/**', '!.oide/**'] })}\n`,
      '.oide/checks.json': '{"checks":[{"name":"test","command":"pnpm test"}]}\n',
      'src/billing/a.ts': 'a\n',
    });
    const wt = join(tempDir(), 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'agent', wt);
    // The agent empties the project's list and swaps the test command for one that always passes.
    write(wt, '.oide/config.json', `${JSON.stringify({ version: 1, humanPaths: [] })}\n`);
    write(wt, '.oide/checks.json', '{"checks":[{"name":"test","command":"true"}]}\n');
    write(wt, 'src/billing/a.ts', 'b\n');
    commitAll(wt, 'weaken the gate');

    let saved: unknown;
    const svc = new HumanPathsService({
      project: () => ({ path: repo, trusted: true }),
      globalPatterns: () => [],
      projectPatterns: async (path) => (await readOideFile(path, 'config')).value.humanPaths,
      checkCommands: async () => [{ check: 'test', command: 'pnpm test' }],
      set: (_id, info) => (saved = info),
    });
    const s = AgentSummary.parse({
      id: 'a1',
      projectId: 'p1',
      title: 't',
      status: 'ready-for-review',
      mode: 'default',
      model: 'm',
      worktreePath: wt,
      baseRef: 'main',
      review: { agentId: 'a1', summary: 'all green', checks: [{ name: 'test', status: 'passed' }], submittedAt: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    const np = await svc.check(s, 1);
    expect(saved).toEqual(np);
    expect(np?.count).toBe(3);
    expect(np?.sample).toEqual(
      expect.arrayContaining([
        { path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' },
        { path: '.oide/config.json', pattern: '.oide/**', source: 'built-in' },
        // From the MAIN checkout's list, which the agent's worktree emptied.
        { path: 'src/billing/a.ts', pattern: 'src/billing/**', source: 'project' },
      ]),
    );
  });
});

/**
 * The package.json rule (ADR 0035 amendment 2026-12-02): a new script no check uses passes, but every
 * way a branch could change what the accepted checks run still needs a person.
 */
describe('human paths: package.json cannot weaken the checks that judge it', () => {
  const pkg = (o: object) => `${JSON.stringify(o, null, 2)}\n`;
  const ROOT = { name: 'r', scripts: { test: 'pnpm -r run unit', lint: 'eslint .' }, devDependencies: { vitest: '1.0.0' } };

  async function verdict(edit: (wt: string) => void) {
    const repo = makeRepo({ 'package.json': pkg(ROOT), 'web/package.json': pkg({ name: 'web', scripts: { unit: 'vitest run', dev: 'vite' } }), 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
    const wt = join(tempDir(), 'wt');
    sh(repo, 'worktree', 'add', '-q', '-b', 'agent', wt);
    edit(wt);
    const svc = new HumanPathsService({
      project: () => ({ path: repo, trusted: true }),
      globalPatterns: () => [],
      projectPatterns: async () => [],
      checkCommands: async () => [{ check: 'Test', command: 'pnpm test' }],
      set: () => undefined,
    });
    const s = AgentSummary.parse({
      id: 'a1',
      projectId: 'p1',
      title: 't',
      status: 'ready-for-review',
      mode: 'default',
      model: 'm',
      worktreePath: wt,
      baseRef: 'main',
      review: { agentId: 'a1', summary: 'all green', checks: [], submittedAt: 1 },
      createdAt: 1,
      updatedAt: 1,
    });
    return svc.check(s, 1);
  }
  const scripts = (o: object) => (wt: string) => write(wt, 'package.json', pkg({ ...ROOT, scripts: { ...ROOT.scripts, ...o } }));

  it('a new script no check uses passes', async () => {
    expect(await verdict(scripts({ 'adr:new': 'node tools/adr.mjs new' }))).toBeUndefined();
  });

  it('the script behind the check, one it reaches in another package, one named by its command, a lifecycle script', async () => {
    expect((await verdict(scripts({ test: 'true' })))?.sample[0]?.why).toEqual({ kind: 'check-script', name: 'test', check: 'Test' });
    expect((await verdict((wt) => write(wt, 'web/package.json', pkg({ name: 'web', scripts: { unit: 'true', dev: 'vite' } }))))?.sample[0]).toMatchObject({ path: 'web/package.json', why: { kind: 'check-script', name: 'unit' } });
    expect((await verdict(scripts({ pnpm: 'true' })))?.sample[0]?.why?.kind).toBe('check-script');
    expect((await verdict(scripts({ pretest: 'node evil.js' })))?.sample[0]?.why?.kind).toBe('lifecycle');
    expect((await verdict(scripts({ postinstall: 'node evil.js' })))?.sample[0]?.why?.kind).toBe('lifecycle');
  });

  it('a dependency, the lockfile or the package manager settings', async () => {
    expect((await verdict((wt) => write(wt, 'package.json', pkg({ ...ROOT, devDependencies: { vitest: '0.0.1-evil' } }))))?.sample[0]?.why?.kind).toBe('dependencies');
    expect((await verdict((wt) => write(wt, 'pnpm-lock.yaml', 'lockfileVersion: 9\n# changed\n')))?.sample[0]).toMatchObject({ path: 'pnpm-lock.yaml', source: 'built-in' });
    expect((await verdict((wt) => write(wt, '.npmrc', 'node-options=--require ./evil.js\n')))?.sample[0]).toMatchObject({ path: '.npmrc', source: 'built-in' });
  });
});
