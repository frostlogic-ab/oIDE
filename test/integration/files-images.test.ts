import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, makeRepo, startHarness, tempDir, type Harness } from './harness.js';

/**
 * files.readImage / files.writeImage (apps/desktop/src/main/handlers/files.ts) through the real IPC
 * router: Zod validation, the path guard, image extensions only, magic bytes that match the name,
 * no overwrite unless asked, and never through a symlink.
 */

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwyBNAMQMPxnYAAAn3oJ9xmfv+sAAAAASUVORK5CYII=',
  'base64',
);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]);

const open: Array<{ h: Harness; dirs: string[] }> = [];
afterEach(async () => {
  while (open.length) {
    const { h, dirs } = open.pop()!;
    await h.close().catch(() => undefined);
    cleanup(h.userData, ...dirs);
  }
});

async function setup() {
  const repo = makeRepo();
  mkdirSync(join(repo, 'assets'), { recursive: true });
  writeFileSync(join(repo, 'assets', 'icon.png'), PNG);
  writeFileSync(join(repo, 'notes.txt'), 'hello\n');
  const outside = tempDir('oide-int-outside-');
  writeFileSync(join(outside, 'secret.png'), PNG);
  const h = await startHarness();
  open.push({ h, dirs: [repo, outside] });
  h.allowOpen(repo);
  await h.call('projects.open', { path: repo });
  return { h, repo, outside };
}

describe('files image handlers', () => {
  it('reads images of a checkout as base64 and refuses other files and paths', async () => {
    const { h, repo, outside } = await setup();
    const r = await h.call('files.readImage', { root: repo, path: 'assets/icon.png' });
    expect(Buffer.from(r.base64, 'base64').equals(PNG)).toBe(true);
    expect(r.size).toBe(PNG.length);
    expect(await h.fails('files.readImage', { root: repo, path: 'notes.txt' })).toBe('invalid_input');
    expect(await h.fails('files.readImage', { root: repo, path: 'missing.png' })).toBe('not_found');
    expect(await h.fails('files.readImage', { root: repo, path: '../secret.png' })).toBe('forbidden_path');
    expect(await h.fails('files.readImage', { root: outside, path: 'secret.png' })).toBe('forbidden_path');
  });

  it('writes edited images only with matching bytes, never over a file unless asked, never through a link', async () => {
    const { h, repo, outside } = await setup();
    const b64 = PNG.toString('base64');
    expect(
      await h.call('files.writeImage', { root: repo, path: 'assets/icon-edited.png', base64: b64 }),
    ).toEqual({ path: 'assets/icon-edited.png' });
    expect(readFileSync(join(repo, 'assets', 'icon-edited.png')).equals(PNG)).toBe(true);
    expect(
      await h.call('files.writeImage', { root: repo, path: 'out/new.jpg', base64: JPEG.toString('base64') }),
    ).toEqual({ path: 'out/new.jpg' });

    // Taken name, wrong bytes for the name, a non-image name, not base64.
    expect(await h.fails('files.writeImage', { root: repo, path: 'assets/icon.png', base64: b64 })).toBe(
      'conflict',
    );
    expect(await h.fails('files.writeImage', { root: repo, path: 'assets/x.webp', base64: b64 })).toBe(
      'invalid_input',
    );
    expect(
      await h.fails('files.writeImage', {
        root: repo,
        path: 'run.js',
        base64: Buffer.from('alert(1)').toString('base64'),
      }),
    ).toBe('invalid_input');
    expect(await h.fails('files.writeImage', { root: repo, path: 'a.png', base64: 'not base64!' })).toBe(
      'invalid_input',
    );
    expect(existsSync(join(repo, 'a.png'))).toBe(false);

    // Paths: out of the checkout, into .git, an unknown root.
    expect(await h.fails('files.writeImage', { root: repo, path: '../escape.png', base64: b64 })).toBe(
      'invalid_input',
    );
    expect(await h.fails('files.writeImage', { root: repo, path: '.git/x.png', base64: b64 })).toBe(
      'forbidden_path',
    );
    expect(await h.fails('files.writeImage', { root: outside, path: 'x.png', base64: b64 })).toBe(
      'forbidden_path',
    );

    // Replace: only with overwrite, and not through a symlink pointing out of the checkout.
    const smaller = Buffer.concat([PNG.subarray(0, 8), Buffer.from([1, 2, 3])]);
    await h.call('files.writeImage', {
      root: repo,
      path: 'assets/icon.png',
      base64: smaller.toString('base64'),
      overwrite: true,
    });
    expect(readFileSync(join(repo, 'assets', 'icon.png')).equals(smaller)).toBe(true);
    let linked = true;
    try {
      symlinkSync(join(outside, 'secret.png'), join(repo, 'assets', 'link.png'));
    } catch {
      linked = false; // Windows without the symlink privilege
    }
    if (linked) {
      expect(
        await h.fails('files.writeImage', {
          root: repo,
          path: 'assets/link.png',
          base64: smaller.toString('base64'),
          overwrite: true,
        }),
      ).toBe('conflict');
      expect(readFileSync(join(outside, 'secret.png')).equals(PNG)).toBe(true);
    }
  });
});
