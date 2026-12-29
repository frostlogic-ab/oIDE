import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findExecutable, pathKey } from '@oide/git';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { AllowedRoots } from '../security/roots.js';
import type { Platform } from './platform.js';
import { ProjectsService } from './projects.js';

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(platform: Partial<Platform> = {}, gitDirs: string[] = []) {
  const parent = mkdtempSync(join(tmpdir(), 'oide-projects-'));
  dirs.push(parent);
  const folder = join(parent, 'acme');
  mkdirSync(folder);
  writeFileSync(join(folder, 'README.md'), 'hi');
  const store = openStore(':memory:');
  const project = store.projects.open(folder, { name: 'acme' });
  const roots = new AllowedRoots();
  roots.add(folder, 'project');
  const emit = vi.fn();
  const ctx = { userDataDir: join(parent, 'oide-data'), roots, emit, log: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } } as unknown as MainContext;
  const svc = new ProjectsService({ ctx, store, platform: platform as Platform, picked: new Set([pathKey(parent)]), gitDirs });
  const removed = vi.fn();
  svc.onRemoved(removed);
  return { svc, store, project, parent, folder, roots, emit, removed };
}

describe('ProjectsService.remove / delete', () => {
  it('Remove keeps the folder and tells the hooks not to delete files', async () => {
    const { svc, store, project, folder, roots, removed } = setup();
    await svc.remove(project.id);
    expect(store.projects.get(project.id)).toBeUndefined();
    expect(roots.list()).not.toContain(folder);
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: project.id }), {});
    expect(existsSync(folder)).toBe(true);
  });

  it('Remove & delete needs the typed name, then removes the project and trashes its folder', async () => {
    const trashItem = vi.fn(async (p: string) => rmSync(p, { recursive: true, force: true }));
    const { svc, store, project, folder, removed } = setup({ trashItem });
    await expect(svc.delete(project.id, 'acm')).rejects.toMatchObject({ code: 'invalid_input' });
    expect(store.projects.get(project.id)).toBeDefined();
    expect(trashItem).not.toHaveBeenCalled();

    expect(await svc.delete(project.id, 'acme')).toEqual({ deleted: true });
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: project.id }), { deleteFiles: true });
    expect(trashItem).toHaveBeenCalledWith(folder);
    expect(store.projects.get(project.id)).toBeUndefined();
    expect(existsSync(folder)).toBe(false);
  });

  it('reports a folder the trash refused, with the project already removed', async () => {
    const trashItem = vi.fn(async () => {
      throw new Error('EBUSY: resource busy or locked');
    });
    const { svc, store, project, folder } = setup({ trashItem });
    expect(await svc.delete(project.id, 'acme')).toEqual({ deleted: false, error: 'EBUSY: resource busy or locked' });
    expect(store.projects.get(project.id)).toBeUndefined();
    expect(existsSync(folder)).toBe(true);
  });

  it('never deletes the home folder', async () => {
    const { svc, store } = setup();
    const home = store.projects.open((await import('node:os')).homedir(), { name: 'home' });
    await expect(svc.delete(home.id, 'home')).rejects.toMatchObject({ code: 'forbidden_path' });
    expect(store.projects.get(home.id)).toBeDefined();
  });
});

describe('ProjectsService.trust', () => {
  it('with ask, shows the question an open shows, and Trust project trusts it', async () => {
    const confirmTrust = vi.fn(async () => true);
    const { svc, store, project, folder } = setup({ confirmTrust });
    const changed = vi.fn();
    svc.onTrustChanged(changed);
    expect(await svc.trust(project.id, true, { ask: true })).toMatchObject({ id: project.id, trusted: true });
    expect(confirmTrust.mock.calls).toEqual([[{ name: 'acme', path: folder }]]);
    expect(store.projects.get(project.id)?.trusted).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('with ask, Not now is declined and leaves it untrusted', async () => {
    const { svc, store, project, emit } = setup({ confirmTrust: async () => false });
    const changed = vi.fn();
    svc.onTrustChanged(changed);
    await expect(svc.trust(project.id, true, { ask: true })).rejects.toMatchObject({ code: 'declined' });
    expect(store.projects.get(project.id)?.trusted).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('asks nothing without ask, nor when trust goes off', async () => {
    const confirmTrust = vi.fn(async () => false);
    const { svc, project } = setup({ confirmTrust });
    expect((await svc.trust(project.id, true)).trusted).toBe(true);
    expect((await svc.trust(project.id, false, { ask: true })).trusted).toBe(false);
    expect(confirmTrust).not.toHaveBeenCalled();
  });

  it('a project removed while the question is open is not found', async () => {
    const s = setup({
      confirmTrust: async () => {
        await s.svc.remove(s.project.id);
        return true;
      },
    });
    await expect(s.svc.trust(s.project.id, true, { ask: true })).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('ProjectsService without git', () => {
  const git = findExecutable('git')!;
  const noGit = () => vi.stubEnv('PATH', tmpdir());
  const missing = { code: 'git_missing', reason: 'git_missing' };

  it('says git is not installed for a plain folder and for a repository, and makes nothing', async () => {
    const { svc, parent, folder } = setup();
    noGit();
    await expect(svc.open(folder)).rejects.toMatchObject(missing);
    await expect(svc.initFolder(folder)).rejects.toMatchObject(missing);
    expect(existsSync(join(folder, '.git'))).toBe(false);
    await expect(svc.create(parent, 'fresh')).rejects.toMatchObject(missing);
    await expect(svc.clone('https://example.invalid/a/b.git', parent, 'fresh')).rejects.toMatchObject(missing);
    expect(existsSync(join(parent, 'fresh'))).toBe(false);

    execFileSync(git, ['init', '-q'], { cwd: folder });
    await expect(svc.open(folder)).rejects.toMatchObject(missing);
    await expect(svc.initFolder(folder)).rejects.toMatchObject(missing);
  });

  it('opens the folder once git is on PATH, in the same run', async () => {
    const { svc, project, folder } = setup();
    execFileSync(git, ['init', '-q'], { cwd: folder });
    const path = process.env.PATH!;
    noGit();
    await expect(svc.open(folder)).rejects.toMatchObject(missing);
    vi.stubEnv('PATH', path);
    expect(realpathSync((await svc.open(folder))!.path)).toBe(realpathSync(project.path));
  });

  it("finds a git installed where the installer puts it, though this process's PATH does not say so", async () => {
    const { svc, folder } = setup({}, [dirname(git)]);
    noGit();
    await expect(svc.open(folder)).rejects.toMatchObject({ code: 'not_a_repo' });
    // oIDE's agents and terminals find it too.
    expect(process.env.PATH!.split(delimiter)[0]).toBe(dirname(git));
  });

  it('with git, a plain folder is still not_a_repo', async () => {
    const { svc, folder } = setup();
    await expect(svc.open(folder)).rejects.toMatchObject({ code: 'not_a_repo' });
  });
});

describe('ProjectsService without a git identity', () => {
  /** This computer's own git config never counts. */
  function noIdentity(config = '') {
    const s = setup();
    const file = join(s.parent, 'gitconfig');
    writeFileSync(file, `[user]\n\tuseConfigOnly = true\n${config}`);
    vi.stubEnv('GIT_CONFIG_GLOBAL', file);
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) vi.stubEnv(k, undefined);
    return s;
  }

  it('says so with the commands before anything is created', async () => {
    const { svc, parent } = noIdentity();
    await expect(svc.create(parent, 'fresh')).rejects.toMatchObject({ reason: 'no_identity', message: expect.stringContaining('Git needs your name and email for the first commit. In a terminal, run `git config --global user.name') });
    expect(existsSync(join(parent, 'fresh'))).toBe(false);
  });

  it('git refusing the first commit for it gives the same reason, and leaves nothing behind', async () => {
    const { svc, parent } = noIdentity('\tname = N\n\temail = n@example.com\n');
    // Configured, but the environment empties it: only the commit itself finds out.
    vi.stubEnv('GIT_AUTHOR_NAME', '');
    await expect(svc.create(parent, 'fresh')).rejects.toMatchObject({ reason: 'no_identity', message: expect.stringContaining('Git needs your name and email for the first commit (') });
    expect(existsSync(join(parent, 'fresh'))).toBe(false);
  });
});
