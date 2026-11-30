import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { AllowedRoots } from '../security/roots.js';
import type { Platform } from './platform.js';
import { ProjectsService } from './projects.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(platform: Partial<Platform> = {}) {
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
  const ctx = { roots, emit, log: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } } as unknown as MainContext;
  const svc = new ProjectsService({ ctx, store, platform: platform as Platform });
  const removed = vi.fn();
  svc.onRemoved(removed);
  return { svc, store, project, folder, roots, emit, removed };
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
