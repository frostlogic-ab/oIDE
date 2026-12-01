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
