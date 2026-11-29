import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { IpcError } from '../main/ipc/router.js';
import { browse, isInside, MAX_ENTRIES } from './browse.js';

describe('isInside', () => {
  const fsRoot = parse(process.cwd()).root;
  const a = resolve(fsRoot, 'a');
  const ab = join(a, 'b');

  it('is true for the root itself and for anything nested', () => {
    expect(isInside(ab, ab)).toBe(true);
    expect(isInside(ab, join(ab, 'c'))).toBe(true);
    expect(isInside(ab, join(ab, 'c', 'd', 'e.txt'))).toBe(true);
    expect(isInside(a, ab)).toBe(true);
  });

  it('is false for a sibling that only shares a name prefix', () => {
    expect(isInside(ab, `${ab}c`)).toBe(false);
    expect(isInside(ab, join(a, 'bc'))).toBe(false);
    expect(isInside(ab, join(a, 'bc', 'x'))).toBe(false);
  });

  it('is false for the parent and for unrelated folders', () => {
    expect(isInside(ab, a)).toBe(false);
    expect(isInside(ab, fsRoot)).toBe(false);
    expect(isInside(ab, resolve(fsRoot, 'z'))).toBe(false);
  });

  it('resolves `..` segments before comparing', () => {
    expect(isInside(ab, join(ab, '..', 'x'))).toBe(false);
    expect(isInside(ab, join(ab, 'c', '..', 'd'))).toBe(true);
  });

  it('treats the file system root as containing everything on its drive', () => {
    expect(isInside(fsRoot, ab)).toBe(true);
    expect(isInside(fsRoot, fsRoot)).toBe(true);
    expect(isInside(fsRoot, resolve(fsRoot, 'x', 'y'))).toBe(true);
  });

  it.skipIf(process.platform !== 'win32')('handles drives (Windows)', () => {
    expect(isInside('C:\\a', 'D:\\a\\b')).toBe(false);
    expect(isInside('C:\\a', 'C:\\a\\b')).toBe(true);
    expect(isInside('C:\\a\\b', 'C:\\a\\bc')).toBe(false);
    expect(isInside('C:\\', 'C:\\a')).toBe(true);
    expect(isInside('C:\\', 'D:\\a')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('treats `/` as containing every absolute path (POSIX)', () => {
    expect(isInside('/', '/a/b')).toBe(true);
    expect(isInside('/a/b', '/a/bc')).toBe(false);
  });
});

describe('browse', () => {
  let root: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-browse-test-')));
    mkdirSync(join(root, 'tree', 'zeta'), { recursive: true });
    mkdirSync(join(root, 'tree', 'alpha'));
    mkdirSync(join(root, 'tree', 'Beta'));
    writeFileSync(join(root, 'tree', 'b.txt'), '');
    writeFileSync(join(root, 'tree', 'a.txt'), '');
    writeFileSync(join(root, 'tree', 'c.md'), '');
    mkdirSync(join(root, 'elsewhere'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  async function failure(p: Promise<unknown>): Promise<IpcError> {
    try {
      await p;
    } catch (err) {
      return err as IpcError;
    }
    throw new Error('expected a rejection');
  }

  it('lists folders first, then files, each sorted by name', async () => {
    const res = await browse(root, join(root, 'tree'), root);
    expect(res.path).toBe(join(root, 'tree'));
    expect(res.root).toBe(root);
    expect(res.truncated).toBe(false);
    expect(res.entries.map((e) => `${e.dir ? 'd' : 'f'}:${e.name}`)).toEqual(['d:alpha', 'd:Beta', 'd:zeta', 'f:a.txt', 'f:b.txt', 'f:c.md']);
    expect(res.parent).toBe(root);
  });

  it('has no parent at the browse root', async () => {
    const res = await browse(root, root, root);
    expect(res.path).toBe(root);
    expect(res.parent).toBeNull();
    expect(res.entries.map((e) => e.name).sort()).toEqual(['elsewhere', 'tree']);
  });

  it('uses the fallback when no path (or a blank one) is given', async () => {
    expect((await browse(root, undefined, join(root, 'tree'))).path).toBe(join(root, 'tree'));
    expect((await browse(root, '   ', join(root, 'tree'))).path).toBe(join(root, 'tree'));
  });

  it('refuses a folder outside the root with forbidden_path', async () => {
    const inner = join(root, 'tree');
    expect((await failure(browse(inner, join(root, 'elsewhere'), inner))).code).toBe('forbidden_path');
    expect((await failure(browse(inner, root, inner))).code).toBe('forbidden_path');
    expect((await failure(browse(inner, join(inner, '..', 'elsewhere'), inner))).code).toBe('forbidden_path');
  });

  it('refuses relative paths, NUL bytes and network shares with invalid_input', async () => {
    for (const bad of ['tree', './tree', '../tree', `${root}\0`, '//server/share', '\\\\server\\share']) {
      expect((await failure(browse(root, bad, root))).code, bad).toBe('invalid_input');
    }
  });

  it('answers not_found for a missing path', async () => {
    expect((await failure(browse(root, join(root, 'missing'), root))).code).toBe('not_found');
  });

  it('lists the folder of a file path', async () => {
    const res = await browse(root, join(root, 'tree', 'a.txt'), root);
    expect(res.path).toBe(join(root, 'tree'));
    expect(res.entries.some((e) => e.name === 'a.txt')).toBe(true);
  });

  it('truncates very large folders', async () => {
    const big = join(root, 'big');
    mkdirSync(big);
    for (let i = 0; i < MAX_ENTRIES + 5; i++) writeFileSync(join(big, `f${String(i).padStart(5, '0')}`), '');
    const res = await browse(root, big, root);
    expect(res.entries).toHaveLength(MAX_ENTRIES);
    expect(res.truncated).toBe(true);
  });

  it('refuses a link that leaves the root and shows a linked folder as a folder', async () => {
    const inner = join(root, 'tree');
    try {
      symlinkSync(join(root, 'elsewhere'), join(inner, 'link-out'), 'junction');
    } catch {
      return; // no permission to create links on this machine
    }
    // The link is resolved before the check, so it lands outside `inner`.
    expect((await failure(browse(inner, join(inner, 'link-out'), inner))).code).toBe('forbidden_path');
    const res = await browse(inner, inner, inner);
    expect(res.entries.find((e) => e.name === 'link-out')?.dir).toBe(true);
  });
});
