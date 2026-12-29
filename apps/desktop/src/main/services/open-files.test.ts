import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AllowedRoots } from '../security/roots';
import { filesFromArgv, MAX_FILES_PER_OPEN, OpenFiles, type CheckoutSources } from './open-files';

let base: string;
let project: string;
let loose: string;
let worktree: string;

beforeAll(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'oide-open-')));
  project = join(base, 'project');
  loose = join(base, 'downloads');
  worktree = join(base, 'worktrees', 'agent-1');
  mkdirSync(join(project, 'src'), { recursive: true });
  mkdirSync(join(project, '.git'), { recursive: true });
  mkdirSync(loose, { recursive: true });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(project, 'src', 'app.ts'), 'export {};\n');
  writeFileSync(join(project, '.git', 'COMMIT_EDITMSG'), 'msg\n');
  writeFileSync(join(loose, 'notes.md'), '# notes\n');
  writeFileSync(join(loose, 'secret.txt'), 'no\n');
  writeFileSync(join(worktree, 'feature.js'), '1\n');
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

const checkouts = (): CheckoutSources => ({
  agents: { list: () => [{ projectId: 'p1', worktreePath: worktree }] },
  projects: { get: (id) => (id === 'p1' ? { path: project } : undefined), list: () => [{ id: 'p1', path: project }] },
});

function make() {
  const roots = new AllowedRoots();
  roots.add(project, 'project');
  roots.add(worktree, 'worktree');
  const notify = vi.fn();
  const track = vi.fn();
  const log = { debug() {}, info() {}, warn() {}, error() {} };
  return { roots, notify, track, open: new OpenFiles({ roots, checkouts: checkouts(), log, notify, track }) };
}

describe('filesFromArgv', () => {
  it('skips the executable and switches, and resolves relative paths against the working folder', () => {
    const cwd = join(base, 'cwd');
    expect(filesFromArgv(['oide.exe', '--updated', join(loose, 'notes.md'), 'rel/a.ts', '-psn_0_123'], { cwd })).toEqual([join(loose, 'notes.md'), join(cwd, 'rel', 'a.ts')]);
  });

  it("drops a dev run's app folder and anything under it", () => {
    const app = join(base, 'app');
    expect(filesFromArgv(['electron.exe', app, join(app, 'out', 'main', 'index.js'), join(loose, 'notes.md')], { cwd: base, ignoreUnder: [app] })).toEqual([join(loose, 'notes.md')]);
  });

  it('turns file:// URLs (Linux desktop entries pass %U) into paths and drops other URLs', () => {
    const md = join(loose, 'notes.md');
    expect(filesFromArgv(['oide', pathToFileURL(md).href, 'https://example.com/a.ts', 'vscode://x'], { cwd: base })).toEqual([md]);
  });

  it('opens at most MAX_FILES_PER_OPEN files', () => {
    const many = Array.from({ length: 50 }, (_, i) => join(loose, `${i}.ts`));
    expect(filesFromArgv(['oide', ...many], { cwd: base })).toHaveLength(MAX_FILES_PER_OPEN);
  });
});

describe('OpenFiles', () => {
  it('waiting: true once a path given just now turned out to be a file, until a window takes it', async () => {
    const { open } = make();
    expect(await open.waiting()).toBe(false);
    void open.enqueue([join(base, 'missing.md')], 'shell');
    expect(await open.waiting()).toBe(false);
    void open.enqueue([join(loose, 'notes.md')], 'shell');
    expect(await open.waiting()).toBe(true);
    open.take();
    expect(await open.waiting()).toBe(false);
  });

  it('opens a project file in its project, an agent worktree file in its worktree, and anything else alone', async () => {
    const { open, track } = make();
    const reqs = await open.resolve([join(project, 'src', 'app.ts'), join(worktree, 'feature.js'), join(loose, 'notes.md')], 'shell');
    expect(reqs).toEqual([
      { root: project, path: 'src/app.ts', external: false },
      { root: worktree, path: 'feature.js', external: false },
      { root: loose, path: 'notes.md', external: true },
    ]);
    expect(track.mock.calls.map((c) => c[0])).toEqual([
      { source: 'shell', kind: 'typescript', in_project: true },
      { source: 'shell', kind: 'javascript', in_project: true },
      { source: 'shell', kind: 'markdown', in_project: false },
    ]);
  });

  it('allows exactly the opened loose file: not its folder, its neighbours or paths under it', async () => {
    const { open, roots } = make();
    await open.resolve([join(loose, 'notes.md')], 'dialog');
    expect(roots.assertAllowed(join(loose, 'notes.md'), ['file'])).toBe(join(loose, 'notes.md'));
    expect(roots.assertAllowed(join(loose, 'x', '..', 'notes.md'))).toBe(join(loose, 'notes.md'));
    expect(() => roots.assertAllowed(loose)).toThrow(/outside the allowed folder/);
    expect(() => roots.assertAllowed(join(loose, 'secret.txt'))).toThrow(/outside the allowed folder/);
    expect(() => roots.assertAllowed(join(loose, 'notes.md', 'child'))).toThrow(/outside the allowed folder/);
    expect(() => roots.assertAllowed('notes.md', ['file'])).toThrow(/outside the allowed folder/);
    // Folder kinds are unchanged.
    expect(roots.assertAllowed(join(project, 'src', 'new.ts'), ['project'])).toBe(join(project, 'src', 'new.ts'));
  });

  it('finds the project of a file when the project was opened through a link to its folder', async () => {
    const link = join(base, 'project-link');
    symlinkSync(project, link, process.platform === 'win32' ? 'junction' : 'dir');
    const roots = new AllowedRoots();
    const log = { debug() {}, info() {}, warn() {}, error() {} };
    const linked: CheckoutSources = { agents: { list: () => [] }, projects: { get: () => ({ path: link }), list: () => [{ id: 'p1', path: link }] } };
    const open = new OpenFiles({ roots, checkouts: linked, log, notify: () => {} });
    expect(await open.resolve([join(project, 'src', 'app.ts')], 'shell')).toEqual([{ root: link, path: 'src/app.ts', external: false }]);
    expect(roots.list('file')).toEqual([]);
  });

  it("opens git's own files alone, never as a path into .git", async () => {
    const { open } = make();
    expect(await open.resolve([join(project, '.git', 'COMMIT_EDITMSG')], 'shell')).toEqual([{ root: join(project, '.git'), path: 'COMMIT_EDITMSG', external: true }]);
  });

  it('skips folders, missing files, relative paths, duplicates and (on Windows) network paths', async () => {
    const { open, roots } = make();
    const reqs = await open.resolve([loose, join(loose, 'missing.ts'), 'notes.md', join(loose, 'notes.md'), join(loose, 'notes.md'), '\\\\host\\share\\a.ts'], 'shell');
    expect(reqs).toEqual([{ root: loose, path: 'notes.md', external: true }]);
    expect(roots.list('file')).toEqual([join(loose, 'notes.md')]);
  });

  it('queues requests for the next window and tells the active one', async () => {
    const { open, notify } = make();
    expect(await open.enqueue([join(loose, 'missing.ts')], 'shell')).toBe(0);
    expect(notify).not.toHaveBeenCalled();
    expect(await open.enqueue([join(loose, 'notes.md'), join(project, 'src', 'app.ts')], 'shell')).toBe(2);
    expect(notify).toHaveBeenCalledWith(2);
    expect(open.take()).toHaveLength(2);
    expect(open.take()).toEqual([]);
  });
});
