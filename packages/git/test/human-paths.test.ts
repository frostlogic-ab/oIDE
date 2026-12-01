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
    const { files, scripts } = await humanPathChanges(repo, 'main');
    expect(files).toEqual(expect.arrayContaining([{ path: 'checks.json', oldPath: '.oide/checks.json' }, { path: 'a.ts' }, { path: 'new/u.ts' }]));
    expect(scripts).toEqual([]);
  });

  it('flags a package.json whose scripts changed, not one whose dependencies changed', async () => {
    const repo = agentRepo({ 'package.json': pkg({ name: 'x', scripts: { test: 'vitest run' }, dependencies: { a: '1' } }), 'web/package.json': pkg({ name: 'w', scripts: { build: 'vite' } }) });
    write(repo, 'package.json', pkg({ name: 'x', scripts: { test: 'vitest run' }, dependencies: { a: '2' } }));
    write(repo, 'web/package.json', pkg({ name: 'w', scripts: { build: 'true' } }));
    const { scripts } = await humanPathChanges(repo, 'main');
    expect(scripts).toEqual(['web/package.json']);
  });

  it('flags a new package.json with scripts, a deleted one, and one that is not JSON', async () => {
    const repo = agentRepo({ 'old/package.json': pkg({ scripts: { test: 'x' } }), 'bad/package.json': pkg({ scripts: {} }) });
    write(repo, 'new/package.json', pkg({ scripts: { test: 'x' } }));
    write(repo, 'plain/package.json', pkg({ name: 'no scripts' }));
    rmSync(join(repo, 'old/package.json'));
    write(repo, 'bad/package.json', '{ nope');
    const { scripts } = await humanPathChanges(repo, 'main');
    expect(scripts.sort()).toEqual(['bad/package.json', 'new/package.json', 'old/package.json']);
  });
});
