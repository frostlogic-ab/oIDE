import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_CLI_INSTALL } from '@oide/protocol';
import { assertInside, assertInsideAny, isInside, PathOutsideRootError } from './paths';
import { AllowedRoots } from './roots';
import { isAllowedExternalUrl } from './external';

let base: string;
let root: string;
let outside: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'oide-paths-'));
  root = join(base, 'project');
  outside = join(base, 'secret');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(join(base, 'project-other'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'x');
  writeFileSync(join(outside, 'creds.txt'), 'x');
  // Directory junctions need no admin rights on Windows; plain symlinks elsewhere.
  symlinkSync(outside, join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  symlinkSync(join(root, 'src'), join(base, 'link-into-project'), process.platform === 'win32' ? 'junction' : 'dir');
});

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('assertInside', () => {
  it('accepts the root itself and files inside it', () => {
    expect(isInside(root, root)).toBe(true);
    expect(assertInside(root, join(root, 'src', 'a.ts'))).toMatch(/a\.ts$/);
    expect(isInside(root, 'src/a.ts')).toBe(true);
  });

  it('accepts paths that do not exist yet', () => {
    expect(isInside(root, join(root, 'src', 'new', 'file.ts'))).toBe(true);
  });

  it('rejects .. traversal', () => {
    expect(isInside(root, join(root, '..', 'secret', 'creds.txt'))).toBe(false);
    expect(isInside(root, '../secret/creds.txt')).toBe(false);
    expect(() => assertInside(root, join(root, 'src', '..', '..', 'secret'))).toThrow(PathOutsideRootError);
  });

  it('rejects sibling folders that share a prefix', () => {
    expect(isInside(root, join(base, 'project-other'))).toBe(false);
  });

  it('resolves symlinks/junctions that point outside', () => {
    expect(isInside(root, join(root, 'escape', 'creds.txt'))).toBe(false);
    expect(isInside(root, join(root, 'escape', 'not-yet.txt'))).toBe(false);
  });

  it('follows dangling links: writing through one would create its target outside', () => {
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    symlinkSync(join(outside, 'not-there-yet'), join(root, 'dangling-out'), kind);
    symlinkSync(join(root, 'src', 'later'), join(root, 'dangling-in'), kind);
    expect(isInside(root, join(root, 'dangling-out'))).toBe(false);
    expect(isInside(root, join(root, 'dangling-out', 'x.desktop'))).toBe(false);
    expect(isInside(root, join(root, 'dangling-in', 'x.ts'))).toBe(true);
    // A relative dangling link under a symlinked parent climbs from the parent's real folder.
    if (process.platform !== 'win32') {
      mkdirSync(join(root, 'x', 'y'), { recursive: true });
      mkdirSync(join(root, 'dir'));
      symlinkSync('../../dir', join(root, 'x', 'y', 'a'));
      symlinkSync('../../evil', join(root, 'dir', 'link'));
      expect(isInside(root, join(root, 'x', 'y', 'a', 'link'))).toBe(false);
    }
    // A link cycle neither hangs nor escapes.
    symlinkSync(join(root, 'loop-b'), join(root, 'loop-a'), kind);
    symlinkSync(join(root, 'loop-a'), join(root, 'loop-b'), kind);
    expect(isInside(root, join(root, 'loop-a', 'f'))).toBe(true);
  });

  it('accepts a symlink outside that resolves inside', () => {
    expect(isInside(root, join(base, 'link-into-project', 'a.ts'))).toBe(true);
  });

  it('is case-insensitive on win32/darwin and case-sensitive on linux', () => {
    const upper = join(root.toUpperCase(), 'SRC', 'A.TS');
    expect(isInside(root, upper, { platform: 'win32' })).toBe(true);
    // Pure comparison check independent of the host filesystem:
    expect(isInside('/nonexistent-root/Proj', '/nonexistent-root/proj/x', { platform: 'darwin' })).toBe(true);
    expect(isInside('/nonexistent-root/Proj', '/nonexistent-root/proj/x', { platform: 'linux' })).toBe(false);
  });

  it('rejects NUL bytes and empty roots', () => {
    expect(isInside(root, join(root, 'a\0b'))).toBe(false);
    expect(isInside('', root)).toBe(false);
  });

  it('assertInsideAny picks the matching root and needs absolute candidates', () => {
    const other = join(base, 'project-other');
    expect(assertInsideAny([other, root], join(root, 'src')).root).toBe(root);
    expect(() => assertInsideAny([root], 'src/a.ts')).toThrow(PathOutsideRootError);
    expect(() => assertInsideAny([], join(root, 'src'))).toThrow(PathOutsideRootError);
  });

  it('returns the real path (same as assertInside) and the first matching root', () => {
    const other = join(base, 'project-other');
    const viaLink = join(base, 'link-into-project', 'a.ts');
    expect(assertInsideAny([other, root], viaLink)).toEqual({ root, path: assertInside(root, viaLink) });
    const notYet = join(root, 'src', 'new', 'file.ts');
    expect(assertInsideAny([root], notYet).path).toBe(assertInside(root, notYet));
    // Overlapping roots: the first one that contains the path wins.
    expect(assertInsideAny([root, join(root, 'src')], join(root, 'src', 'a.ts')).root).toBe(root);
    expect(assertInsideAny([join(root, 'src'), root], join(root, 'src', 'a.ts')).root).toBe(join(root, 'src'));
  });

  it('assertInsideAny rejects escapes, siblings, NUL, empty roots and non-iterable-array inputs', () => {
    const other = join(base, 'project-other');
    expect(() => assertInsideAny([root, other], join(root, 'escape', 'creds.txt'))).toThrow(PathOutsideRootError);
    expect(() => assertInsideAny([root], join(root, '..', 'secret', 'creds.txt'))).toThrow(PathOutsideRootError);
    expect(() => assertInsideAny([root], join(root, 'a\0b'))).toThrow(PathOutsideRootError);
    expect(() => assertInsideAny(['', other], join(root, 'src'))).toThrow(PathOutsideRootError);
    expect(assertInsideAny(new Set([other, root]), join(root, 'src')).root).toBe(root);
    try {
      assertInsideAny([root, other], join(outside, 'creds.txt'));
      expect.unreachable();
    } catch (err) {
      expect((err as PathOutsideRootError).root).toBe(`${root}, ${other}`);
      expect((err as PathOutsideRootError).message).toBe(`Path is outside the allowed folder: ${join(outside, 'creds.txt')}`);
    }
  });

  it('assertInside returns the real path and keeps the error shape', () => {
    expect(assertInside(root, 'src/a.ts')).toBe(assertInside(root, join(root, 'src', 'a.ts')));
    try {
      assertInside(root, '../secret');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PathOutsideRootError);
      expect((err as PathOutsideRootError).code).toBe('forbidden_path');
      expect((err as PathOutsideRootError).root).toBe(root);
    }
  });
});

describe('AllowedRoots', () => {
  it('only allows registered roots, optionally by kind', () => {
    const roots = new AllowedRoots();
    expect(() => roots.assertAllowed(join(root, 'src'))).toThrow(PathOutsideRootError);
    roots.add(root, 'project');
    expect(roots.assertAllowed(join(root, 'src'))).toMatch(/src$/);
    expect(() => roots.assertAllowed(join(root, 'src'), ['worktree'])).toThrow();
    roots.remove(root);
    expect(roots.list()).toEqual([]);
  });
});

describe('isAllowedExternalUrl', () => {
  it('allows only https on allow-listed hosts', () => {
    expect(isAllowedExternalUrl('https://github.com/oide-dev/oide/pull/1')).toBe(true);
    expect(isAllowedExternalUrl('https://docs.anthropic.com/x')).toBe(true);
    expect(isAllowedExternalUrl('https://claude.ai/artifact/abc')).toBe(true);
    expect(isAllowedExternalUrl('https://getoide.com')).toBe(true);
    expect(isAllowedExternalUrl('https://www.producthunt.com/products/oide')).toBe(true);
    expect(isAllowedExternalUrl('https://www.producthunt.com/products/oide?utm_source=oide-app')).toBe(true);
    // Only oIDE's own page there: not other products, not redirect links.
    expect(isAllowedExternalUrl('https://www.producthunt.com/products/other')).toBe(false);
    expect(isAllowedExternalUrl('https://www.producthunt.com/r/abc123')).toBe(false);
    expect(isAllowedExternalUrl('https://www.producthunt.com/products/oide/../../r/x')).toBe(false);
    expect(isAllowedExternalUrl('https://evil.producthunt.com/products/oide')).toBe(false);
    expect(isAllowedExternalUrl('http://www.producthunt.com/products/oide')).toBe(false);
    // Only oIDE's own Discord invite, not anyone else's.
    expect(isAllowedExternalUrl('https://discord.gg/CNJC7vt9K5')).toBe(true);
    expect(isAllowedExternalUrl('https://discord.gg/someoneelse')).toBe(false);
    expect(isAllowedExternalUrl('https://discord.gg/CNJC7vt9K5/x')).toBe(false);
    expect(isAllowedExternalUrl('https://evil.discord.gg/CNJC7vt9K5')).toBe(false);
    // git's download page only.
    expect(isAllowedExternalUrl('https://git-scm.com/downloads')).toBe(true);
    expect(isAllowedExternalUrl('https://git-scm.com/book')).toBe(false);
    // The vendors' install pages (Settings › Agent CLIs), and no other page of a host that is not allowed as a whole.
    for (const { url } of Object.values(AGENT_CLI_INSTALL)) expect(isAllowedExternalUrl(url)).toBe(true);
    expect(isAllowedExternalUrl('https://antigravity.google/other')).toBe(false);
    // Open in Figma (ADR 0047): www.figma.com exactly, not its subdomains or look-alikes.
    expect(isAllowedExternalUrl('https://www.figma.com/design/AbCdEf0123456789/Site?node-id=1-2')).toBe(true);
    expect(isAllowedExternalUrl('https://evil.www.figma.com/design/x')).toBe(false);
    expect(isAllowedExternalUrl('https://www.figma.com.evil.io/design/x')).toBe(false);
    expect(isAllowedExternalUrl('https://www.figma.com:8443/design/x')).toBe(false);
    expect(isAllowedExternalUrl('http://www.figma.com/design/x')).toBe(false);
    expect(isAllowedExternalUrl('http://github.com')).toBe(false);
    expect(isAllowedExternalUrl('https://evilgithub.com')).toBe(false);
    expect(isAllowedExternalUrl('https://github.com.evil.io')).toBe(false);
    expect(isAllowedExternalUrl('https://user:pw@github.com')).toBe(false);
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedExternalUrl('not a url')).toBe(false);
  });
});
