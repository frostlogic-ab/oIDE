import { readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, makeRepo, startHarness, tempDir, type Harness } from './harness.js';

/** Files opened from outside the app (file manager, command line, Open file…): docs/wiki/pages/file-associations.md. */
const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function harness(opts: Parameters<typeof startHarness>[0] = {}): Promise<Harness> {
  const h = await startHarness(opts);
  open.push(h);
  dirs.push(h.userData);
  return h;
}

describe('files opened from outside the app', () => {
  it('opens a project file in its project, and a loose file alone: only that file is readable and writable', async () => {
    const repo = makeRepo();
    const loose = realpathSync.native(tempDir('oide-int-loose-'));
    dirs.push(repo, loose);
    writeFileSync(join(loose, 'page.html'), '<p>hi</p>\n');
    writeFileSync(join(loose, 'secret.txt'), 'private\n');
    const h = await harness();
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;

    expect(await h.services.openFiles.enqueue([join(repo, 'README.md'), join(loose, 'page.html'), loose], 'shell')).toBe(2);
    expect(h.eventsOf('files.openRequested')).toEqual([{ count: 2 }]);
    const reqs = await h.call('files.takeOpenRequests', undefined);
    expect(reqs).toEqual([
      { root: project.path, path: 'README.md', external: false },
      { root: loose, path: 'page.html', external: true },
    ]);
    expect(await h.call('files.takeOpenRequests', undefined)).toEqual([]);

    // The loose file reads and saves in place.
    expect(await h.call('files.read', { root: loose, path: 'page.html' })).toEqual({ content: '<p>hi</p>\n', binary: false });
    await h.call('files.write', { root: loose, path: 'page.html', content: '<p>bye</p>\n' });
    expect(readFileSync(join(loose, 'page.html'), 'utf8')).toBe('<p>bye</p>\n');

    // Nothing else in (or under, or above) its folder.
    expect(await h.fails('files.read', { root: loose, path: 'secret.txt' })).toBe('forbidden_path');
    expect(await h.fails('files.read', { root: join(loose, 'sub'), path: '../secret.txt' })).toBe('forbidden_path');
    expect(await h.fails('files.write', { root: loose, path: 'new.txt', content: 'x' })).toBe('forbidden_path');
    expect(await h.fails('files.write', { root: loose, path: 'page.html/x', content: 'x' })).toBe('forbidden_path');
    expect(await h.fails('files.tree', { root: loose, dir: '' })).toBe('forbidden_path');
    expect(await h.fails('files.delete', { root: loose, path: 'page.html' })).toBe('forbidden_path');
    expect(await h.fails('files.rename', { root: loose, from: 'page.html', to: 'other.html' })).toBe('forbidden_path');
    expect(await h.fails('files.read', { root: join(loose, 'page.html'), path: '' })).toBe('forbidden_path');

    // Once gone from disk, it is no longer a file to read.
    rmSync(join(loose, 'page.html'));
    expect(await h.fails('files.read', { root: loose, path: 'page.html' })).toBe('not_found');
  });

  it('never reaches into .git, not even with .git as the root; a git file opened from outside is that file only', async () => {
    const repo = makeRepo();
    dirs.push(repo);
    const h = await harness();
    h.allowOpen(repo);
    await h.call('projects.open', { path: repo });
    const dotGit = join(repo, '.git');
    expect(await h.fails('files.read', { root: dotGit, path: 'config' })).toBe('forbidden_path');
    expect(await h.fails('files.write', { root: dotGit, path: 'hooks/pre-commit', content: '#!/bin/sh\n' })).toBe('forbidden_path');
    expect(await h.fails('files.tree', { root: join(dotGit, 'hooks'), dir: '' })).toBe('forbidden_path');
    // Root-only commands refuse it as a root too (quick open, search, changes, the diff's original).
    expect(await h.fails('files.findByName', { roots: [dotGit], query: 'config' })).toBe('forbidden_path');
    expect(await h.fails('files.searchContent', { searchId: 's1', roots: [dotGit], query: 'url' })).toBe('forbidden_path');
    expect(await h.fails('files.changes', { root: dotGit })).toBe('forbidden_path');
    expect(await h.fails('files.original', { root: dotGit, path: 'config' })).toBe('forbidden_path');
    expect(await h.fails('files.copy', { fromRoot: repo, from: 'README.md', toRoot: dotGit, toDir: 'hooks' })).toBe('forbidden_path');

    writeFileSync(join(dotGit, 'COMMIT_EDITMSG'), 'msg\n');
    const [req] = await h.services.openFiles.resolve([join(dotGit, 'COMMIT_EDITMSG')], 'shell');
    expect(req).toMatchObject({ path: 'COMMIT_EDITMSG', external: true });
    expect((await h.call('files.read', { root: req!.root, path: req!.path })).content).toBe('msg\n');
    expect(await h.fails('files.read', { root: req!.root, path: 'config' })).toBe('forbidden_path');
  });

  it('shows a loose image and lets the image tools replace it, but never save a new file beside it', async () => {
    const loose = realpathSync.native(tempDir('oide-int-img-'));
    dirs.push(loose);
    // The smallest PNG: signature, IHDR, IDAT, IEND (1×1).
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    writeFileSync(join(loose, 'logo.png'), png);
    writeFileSync(join(loose, 'other.png'), png);
    const h = await harness();
    await h.services.openFiles.resolve([join(loose, 'logo.png')], 'shell');
    expect(await h.call('files.readImage', { root: loose, path: 'logo.png' })).toEqual({ base64: png.toString('base64'), size: png.length });
    expect(await h.fails('files.readImage', { root: loose, path: 'other.png' })).toBe('forbidden_path');
    const base64 = png.toString('base64');
    expect(await h.call('files.writeImage', { root: loose, path: 'logo.png', base64, overwrite: true })).toEqual({ path: 'logo.png' });
    expect(await h.fails('files.writeImage', { root: loose, path: 'logo-edited.png', base64 })).toBe('forbidden_path');
    expect(await h.fails('files.writeImage', { root: loose, path: 'other.png', base64, overwrite: true })).toBe('forbidden_path');
    expect(await h.fails('files.writeImage', { root: loose, path: 'logo.png', base64: Buffer.from('not a png').toString('base64'), overwrite: true })).toBe('invalid_input');
  });

  it('Files › Open file… resolves the picked files the same way', async () => {
    const loose = realpathSync.native(tempDir('oide-int-pick-'));
    dirs.push(loose);
    writeFileSync(join(loose, 'style.css'), 'a{}\n');
    const h = await harness({ platform: { pickFiles: async () => [join(loose, 'style.css'), join(loose, 'gone.css')] } });
    expect(await h.call('files.openDialog', undefined)).toEqual([{ root: loose, path: 'style.css', external: true }]);
    expect((await h.call('files.read', { root: loose, path: 'style.css' })).content).toBe('a{}\n');
    // Picks open at once: nothing waits in the queue.
    expect(await h.call('files.takeOpenRequests', undefined)).toEqual([]);
  });
});
