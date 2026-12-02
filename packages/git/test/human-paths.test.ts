import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { humanPathChanges, parseNameStatusPaths } from '../src/human-paths.js';
import { cleanup, commitAll, makeRepo, sh, write } from './helpers.js';

afterAll(cleanup);

const pkg = (o: object) => `${JSON.stringify(o, null, 2)}\n`;

/** A repo on main and an agent branch checked out in place (`agent`), like a worktree. */
function agentRepo(files: Record<string, string>): string {
  const repo = makeRepo(files);
  sh(repo, 'checkout', '-q', '-b', 'agent');
  return repo;
}

describe('parseNameStatusPaths', () => {
  it('reads renames with both sides', () => {
    expect(parseNameStatusPaths('M\0a.ts\0R097\0.oide/checks.json\0docs/checks.json\0D\0b.ts\0')).toEqual([{ path: 'a.ts' }, { path: 'docs/checks.json', oldPath: '.oide/checks.json' }, { path: 'b.ts' }]);
  });
});

describe('humanPathChanges', () => {
  it('lists committed, uncommitted and untracked changes, renames with their old path', async () => {
    const repo = agentRepo({ '.oide/checks.json': '{"checks":[{"name":"test","command":"pnpm test","extra":"padding so git sees a rename"}]}\n', 'a.ts': 'a\n' });
    sh(repo, 'mv', '.oide/checks.json', 'checks.json');
    commitAll(repo, 'move');
    write(repo, 'a.ts', 'a2\n');
    write(repo, 'new/u.ts', 'u\n');
    const { files, packageJsons, context } = await humanPathChanges(repo, 'main');
    expect(files).toEqual(expect.arrayContaining([{ path: 'checks.json', oldPath: '.oide/checks.json' }, { path: 'a.ts' }, { path: 'new/u.ts' }]));
    expect(packageJsons).toEqual([]);
    expect(context).toBeUndefined();
  });

  it('reads each changed package.json on both sides, and the rest of the repo for the reach', async () => {
    const repo = agentRepo({
      'package.json': pkg({ name: 'x', scripts: { test: 'vitest run' } }),
      'web/package.json': pkg({ name: 'w', scripts: { build: 'vite' } }),
      'turbo.json': pkg({ tasks: { typecheck: { dependsOn: ['^build'] } } }),
      'node_modules/dep/package.json': pkg({ name: 'dep' }),
    });
    write(repo, 'package.json', pkg({ name: 'x', scripts: { test: 'vitest run', extra: 'x' } }));
    const { packageJsons, context } = await humanPathChanges(repo, 'main');
    expect(packageJsons).toEqual([{ path: 'package.json', base: pkg({ name: 'x', scripts: { test: 'vitest run' } }), head: pkg({ name: 'x', scripts: { test: 'vitest run', extra: 'x' } }) }]);
    // The unchanged package.json and turbo.json, never one inside node_modules, never the changed one again.
    expect(context).toEqual({ manifests: [pkg({ name: 'w', scripts: { build: 'vite' } })], turbo: [pkg({ tasks: { typecheck: { dependsOn: ['^build'] } } })] });
  });

  it('a new package.json, a deleted one and one that is not JSON', async () => {
    const repo = agentRepo({ 'old/package.json': pkg({ scripts: { test: 'x' } }), 'bad/package.json': pkg({ scripts: {} }) });
    write(repo, 'new/package.json', pkg({ scripts: { test: 'x' } }));
    rmSync(join(repo, 'old/package.json'));
    write(repo, 'bad/package.json', '{ nope');
    const { packageJsons, context } = await humanPathChanges(repo, 'main');
    const by = Object.fromEntries(packageJsons.map((p) => [p.path, p]));
    expect(by['new/package.json']).toMatchObject({ base: undefined, head: pkg({ scripts: { test: 'x' } }) });
    expect(by['old/package.json']).toMatchObject({ base: pkg({ scripts: { test: 'x' } }), head: undefined });
    expect(by['bad/package.json']).toMatchObject({ head: '{ nope' });
    expect(context).toEqual({ manifests: [], turbo: [] });
  });
});
