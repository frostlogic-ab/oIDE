import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { WorktreeInUseError, WorktreeManager } from '../src/worktrees.js';
import { samePath } from '../src/paths.js';
import { cleanup, commitAll, makeRepo, sh, tempDir, write } from './helpers.js';

afterAll(cleanup);

const IGNORE = 'node_modules/\n.env\n.claude/settings.local.json\n.oide/attachments/\n';

function setup() {
  const repo = makeRepo({ '.gitignore': IGNORE, 'a.txt': 'a\n', '.claude/settings.json': '{}\n' });
  const wm = new WorktreeManager({ appDataDir: tempDir('oide-appdata-'), sleep: async () => {} });
  const create = (agentSlug: string) => wm.create({ projectPath: repo, projectId: 'p1', agentSlug, base: 'main' });
  const adopt = (path: string, agentSlug: string, extra: { base?: string; avoidBranches?: string[] } = {}) => wm.adopt({ projectPath: repo, projectId: 'p1', agentSlug, base: 'main', path, ...extra });
  return { repo, wm, create, adopt };
}

describe('WorktreeManager.recycle / adopt (warm worktrees)', () => {
  it("hands a finished agent's folder to the next one: ignored files stay, its changes, files, branch and own settings go", async () => {
    const t = setup();
    const a = await t.create('agent a');
    write(a.path, 'node_modules/marker.txt', 'installed');
    write(a.path, '.env', 'from setup');
    // Kept for A alone: permissions a person allowed it, and the files attached to its messages.
    write(a.path, '.claude/settings.local.json', '{"permissions":{"allow":["Bash(rm:*)"]}}');
    write(a.path, '.oide/attachments/1-secret.txt', 's');
    write(a.path, 'a.txt', 'committed by a\n');
    commitAll(a.path, 'a');
    write(a.path, 'a.txt', 'not committed\n');
    write(a.path, 'scratch/notes.txt', 'untracked');
    // Main moves on meanwhile.
    write(t.repo, 'b.txt', 'b\n');
    const tip = commitAll(t.repo, 'main moves');

    await t.wm.recycle(t.repo, a.path);
    expect(sh(t.repo, 'branch', '--list', a.branch).trim()).toBe('');
    expect((await t.wm.list(t.repo)).find((w) => samePath(w.path, a.path))).toMatchObject({ detached: true, head: tip });

    const b = await t.adopt(a.path, 'agent b');
    expect(samePath(b.path, a.path)).toBe(true);
    expect(b).toMatchObject({ branch: 'oide/agent-b', slug: 'agent-b', baseRef: 'main', baseSha: tip });
    expect(sh(b.path, 'branch', '--show-current').trim()).toBe('oide/agent-b');
    expect(sh(b.path, 'status', '--porcelain').trim()).toBe('');
    expect(readFileSync(join(b.path, 'a.txt'), 'utf8')).toBe('a\n');
    expect(existsSync(join(b.path, 'scratch'))).toBe(false);
    expect(readFileSync(join(b.path, 'node_modules/marker.txt'), 'utf8')).toBe('installed');
    expect(existsSync(join(b.path, '.env'))).toBe(true);
    expect(existsSync(join(b.path, '.claude/settings.local.json'))).toBe(false);
    expect(existsSync(join(b.path, '.claude/settings.json'))).toBe(true);
    expect(existsSync(join(b.path, '.oide/attachments'))).toBe(false);
  });

  it('names the branch as create does: used names and folders are never handed out again', async () => {
    const t = setup();
    const a = await t.create('same');
    await t.wm.recycle(t.repo, a.path);
    // The folder `same` is the recycled one itself, and `same-2` was an earlier agent's branch.
    const b = await t.adopt(a.path, 'same', { avoidBranches: ['oide/same', 'oide/same-2'] });
    expect(b.branch).toBe('oide/same-3');
    const c = await t.create('same');
    expect(c.slug).toBe('same-2');
    expect(samePath(c.path, b.path)).toBe(false);
  });

  it('leaves no untracked file behind when the new base ignores less than main', async () => {
    const t = setup();
    sh(t.repo, 'branch', 'old');
    write(t.repo, '.gitignore', `${IGNORE}dist/\n`);
    commitAll(t.repo, 'ignore dist');
    const a = await t.create('a');
    write(a.path, 'dist/out.js', 'x');
    await t.wm.recycle(t.repo, a.path);
    expect(existsSync(join(a.path, 'dist/out.js'))).toBe(true);
    const b = await t.adopt(a.path, 'b', { base: 'old' });
    expect(sh(b.path, 'status', '--porcelain').trim()).toBe('');
    expect(existsSync(join(b.path, 'dist'))).toBe(false);
  });

  it('refuses a worktree it cannot hand on: main, unknown, locked, mid-rebase, or with files git does not look at', async () => {
    const t = setup();
    await expect(t.wm.recycle(t.repo, t.repo)).rejects.toThrow();
    await expect(t.wm.recycle(t.repo, join(tempDir(), 'nope'))).rejects.toThrow();

    const locked = await t.create('locked');
    sh(t.repo, 'worktree', 'lock', locked.path);
    await expect(t.wm.recycle(t.repo, locked.path)).rejects.toThrow(/locked/);

    const hidden = await t.create('hidden');
    sh(hidden.path, 'update-index', '--skip-worktree', 'a.txt');
    write(hidden.path, 'a.txt', 'local only\n');
    await expect(t.wm.recycle(t.repo, hidden.path)).rejects.toThrow(/does not look at/);

    const rebasing = await t.create('rebasing');
    write(rebasing.path, 'a.txt', 'x\n');
    commitAll(rebasing.path, 'x');
    write(t.repo, 'a.txt', 'y\n');
    commitAll(t.repo, 'y');
    expect(() => sh(rebasing.path, 'rebase', 'main')).toThrow();
    await expect(t.wm.recycle(t.repo, rebasing.path)).rejects.toThrow(/rebase/);
    // Refused before anything changed: the branch is still there.
    expect(sh(t.repo, 'branch', '--list', rebasing.branch).trim()).not.toBe('');
  });

  it('refuses a worktree with a submodule at another commit: neither git step puts one back, so it would be the next agent’s change', async () => {
    const t = setup();
    const lib = makeRepo({ 'lib.txt': '1\n' });
    const allow = ['-c', 'protocol.file.allow=always'];
    sh(t.repo, ...allow, 'submodule', 'add', '-q', lib, 'lib');
    commitAll(t.repo, 'add lib');
    const bumpIn = async (slug: string) => {
      const wt = await t.create(slug);
      sh(wt.path, ...allow, 'submodule', 'update', '-q', '--init');
      return wt;
    };
    const plain = await bumpIn('plain');
    await t.wm.recycle(t.repo, plain.path);

    const bumped = await bumpIn('bumped');
    write(bumped.path, 'lib/lib.txt', '2\n');
    commitAll(join(bumped.path, 'lib'), 'bump');
    commitAll(bumped.path, 'bump lib');
    expect(sh(bumped.path, 'status', '--porcelain').trim()).toBe('');
    await expect(t.wm.recycle(t.repo, bumped.path)).rejects.toThrow(/still has changes/);
    expect(sh(t.repo, 'branch', '--list', bumped.branch).trim()).toBe('');

    // Main moves the submodule after the worktree was emptied: adopt refuses, with no branch left behind.
    write(lib, 'lib.txt', '3\n');
    commitAll(lib, 'three');
    sh(join(t.repo, 'lib'), ...allow, 'pull', '-q');
    commitAll(t.repo, 'main bumps lib');
    await expect(t.adopt(plain.path, 'next')).rejects.toThrow(/still has changes/);
    expect(sh(t.repo, 'branch', '--list', 'oide/next').trim()).toBe('');
    // Submodule clones start dozens of git processes: past 20 s beside the rest of the suite on Windows.
  }, 60_000);

  it('adopt refuses a folder that is gone or has a branch checked out, and leaves no branch behind', async () => {
    const t = setup();
    const gone = await t.create('gone');
    await t.wm.recycle(t.repo, gone.path);
    rmSync(gone.path, { recursive: true, force: true });
    await expect(t.adopt(gone.path, 'next')).rejects.toThrow(/no longer there/);

    const used = await t.create('used');
    await t.wm.recycle(t.repo, used.path);
    sh(used.path, 'switch', '-q', '-c', 'mine');
    await expect(t.adopt(used.path, 'next')).rejects.toBeInstanceOf(WorktreeInUseError);
    expect(sh(t.repo, 'branch', '--list', 'oide/next').trim()).toBe('');
  });

  it('recycling again after it was cut short deletes the branch the agent had', async () => {
    const t = setup();
    const a = await t.create('a');
    sh(a.path, 'checkout', '-q', '--detach', 'main');
    await t.wm.recycle(t.repo, a.path, { branch: a.branch });
    expect(sh(t.repo, 'branch', '--list', a.branch).trim()).toBe('');
  });

  it('prepare makes a detached worktree on main that an agent takes; refresh puts it on main again and keeps ignored files', async () => {
    const t = setup();
    const told: Array<[string, boolean]> = [];
    const onPath = (p: string) => void told.push([p, existsSync(p)]);
    const opts = { projectPath: t.repo, projectId: 'p1' };
    const [one, two] = [await t.wm.prepare(opts, onPath), await t.wm.prepare(opts, onPath)];
    // Told before there is a folder: a quit in between leaves one the caller knows.
    expect(told).toEqual([[one, false], [two, false]]);
    expect(samePath(one, two)).toBe(false);
    expect((await t.wm.list(t.repo)).find((w) => samePath(w.path, one))).toMatchObject({ detached: true, head: await t.wm.baseCommit(t.repo) });

    write(one, 'node_modules/marker.txt', 'installed');
    write(one, 'a.txt', 'changed by the setup\n');
    write(t.repo, 'b.txt', 'b\n');
    const tip = commitAll(t.repo, 'main moves');
    expect(await t.wm.baseCommit(t.repo)).toBe(tip);
    await t.wm.refresh(t.repo, one);
    expect(sh(one, 'rev-parse', 'HEAD').trim()).toBe(tip);
    expect(sh(one, 'status', '--porcelain').trim()).toBe('');
    expect(existsSync(join(one, 'node_modules/marker.txt'))).toBe(true);
    expect(await t.adopt(one, 'next')).toMatchObject({ branch: 'oide/next', baseSha: tip });

    // A branch a person checked out there is theirs: never deleted by a refresh.
    sh(two, 'switch', '-q', '-c', 'mine');
    await expect(t.wm.refresh(t.repo, two)).rejects.toBeInstanceOf(WorktreeInUseError);
    expect(sh(t.repo, 'branch', '--list', 'mine').trim()).not.toBe('');
  });
});
