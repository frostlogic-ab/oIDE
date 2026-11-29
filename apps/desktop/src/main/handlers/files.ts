import { basename, dirname, extname, isAbsolute, join, relative } from 'node:path';
import { checkoutChanges, discardCheckoutChanges, fileHistory, ignoredPaths, originalContent, isInside as gitIsInside, plainFs, samePath } from '@oide/git';
import { buildSearchRegExp, MAX_IMAGE_BYTES, type ArtifactMeta, type FileNode } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { assertInside, isInside, resolveReal } from '../security/paths.js';
import { openDialogFilters } from '../file-associations.js';
import { ContentSearch, FileIndex, replaceInFiles, type ReplaceTarget } from '../services/file-search.js';
import { decodeBase64, imageExt, matchesImageExt, READABLE_IMAGE_EXTS, WRITABLE_IMAGE_EXTS } from '../services/image-files.js';
import { checkoutOf as checkoutIn } from '../services/open-files.js';
import type { Services } from '../services/index.js';

// Not node:fs: in Electron it treats `*.asar` files as folders and keeps them open (@oide/git plain-fs).
const { existsSync, lstatSync, realpathSync } = plainFs;
const { chmod, cp, lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } = plainFs.promises;

const MAX_READ = 5 * 1024 * 1024;
const toPosix = (p: string) => p.split('\\').join('/');

/**
 * True for a path segment that names the repository's `.git` folder. Windows and macOS file systems
 * are case-insensitive (`.GIT` is the same folder). Windows also ignores trailing dots and spaces and
 * opens `.git::$INDEX_ALLOCATION` (an NTFS stream spec) as the folder itself. 8.3 short names
 * (`GIT~1`) are caught by resolving the entry (realpath returns the long name), see `entryIn`.
 */
export const isGitDirName = (seg: string, platform: NodeJS.Platform = process.platform): boolean => {
  if (platform !== 'win32' && platform !== 'darwin') return seg === '.git';
  let folded = seg.toLowerCase();
  if (platform === 'win32') folded = folded.split(':')[0]!.replace(/[. ]+$/, '');
  return folded === '.git';
};
const hasGitDir = (parts: string[]) => parts.some((seg) => isGitDirName(seg));

/** The project (and checkout root) a path belongs to: a project folder or an agent worktree. */
export const checkoutOf = (s: Services, abs: string): { root: string; projectId: string } | undefined => checkoutIn(s, abs);

/** files.* — every path goes through ctx.roots (project, worktree or artifact folders). */
export function registerFileHandlers(router: IpcRouter, s: Services, ctx: MainContext): void {
  const rootOf = (root: string) => ctx.roots.assertAllowed(root, ['project', 'worktree', 'artifact']);
  /** A project or worktree folder as a root (search, changes, paste target…), never `.git` or a folder in it. */
  const checkoutRoot = (root: string) => {
    const { root: base, path } = ctx.roots.resolve(root, ['project', 'worktree']);
    if (hasGitDir(toPosix(relative(resolveReal(base), path)).split('/'))) throw new IpcError('The .git folder is not available here', 'forbidden_path');
    return path;
  };
  const inRoot = (root: string, rel: string) => {
    const r = rootOf(root);
    const abs = assertInside(r, rel || '.');
    // Measured from the registered checkout, not from `root`: a root of `<project>/.git` is refused too.
    const base = ctx.roots.resolve(root, ['project', 'worktree', 'artifact']).root;
    if (hasGitDir(toPosix(relative(resolveReal(base), abs)).split('/'))) throw new IpcError('The .git folder is not available here', 'forbidden_path');
    return { root: r, abs };
  };
  /**
   * `files.read` / `files.write` only: a checkout path as above, or else exactly one file the user
   * opened from outside its projects (a `file` root, services/open-files.ts). `root` is then the
   * file's folder and `rel` its name; the folder itself and every other file in it stay refused.
   */
  const fileIn = (root: string, rel: string): { root?: string; abs: string } => {
    try {
      return inRoot(root, rel);
    } catch (err) {
      if (!rel || typeof root !== 'string' || !isAbsolute(root)) throw err;
      try {
        return { abs: ctx.roots.assertAllowed(join(root, rel), ['file']) };
      } catch {
        throw err;
      }
    }
  };

  // Quick-open index and content search (services/file-search.ts), fed by the checkout watchers.
  const index = new FileIndex({ isWatched: (r) => s.git.isWatching(r), log: ctx.log });
  const search = new ContentSearch({ index, emit: (batch) => void ctx.emit('files.searchResults', batch), log: ctx.log });
  s.git.onCheckoutChange((path) => index.invalidate(path));
  ctx.onQuit(() => {
    search.cancelAll();
    index.dispose();
  }, 'files-search');

  router.register('files.tree', async ({ root, dir }) => {
    const { root: r, abs } = inRoot(root, dir);
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch (err) {
      throw new IpcError(`Cannot list ${dir || '/'}: ${(err as Error).message}`, 'not_found');
    }
    const out: FileNode[] = [];
    for (const e of entries) {
      if (isGitDirName(e.name)) continue;
      const full = join(abs, e.name);
      let kind: FileNode['kind'] | undefined = e.isDirectory() ? 'dir' : e.isFile() ? 'file' : undefined;
      if (e.isSymbolicLink()) {
        if (!isInside(r, full)) continue; // links out of the checkout are not shown
        kind = (await stat(full).catch(() => undefined))?.isDirectory() ? 'dir' : 'file';
      }
      if (!kind) continue;
      out.push({ name: e.name, path: toPosix(relative(r, full)), kind });
    }
    // Ignored entries (VS Code explorer style): one `git check-ignore` per listed folder.
    const ignored = await ignoredPaths(r, out.map((n) => n.path));
    if (ignored.size) for (const n of out) if (ignored.has(n.path)) n.ignored = true;
    return out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
  });

  router.register('files.read', async ({ root, path }) => {
    const { abs } = fileIn(root, path);
    const st = await stat(abs).catch(() => undefined);
    if (!st?.isFile()) throw new IpcError(`Not a file: ${path}`, 'not_found');
    if (st.size > MAX_READ) return { content: '', binary: true };
    const buf = await readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) return { content: '', binary: true };
    return { content: buf.toString('utf8'), binary: false };
  });

  router.register('files.write', async ({ root, path, content }) => {
    if (!path) throw new IpcError('A file path is required', 'invalid_input');
    const { root: r, abs } = fileIn(root, path);
    if (!r) {
      // A file opened on its own: written in place (its folder exists; nothing to index or tell a server).
      await writeFile(abs, content, 'utf8');
      return { ok: true as const };
    }
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, 'utf8');
    index.invalidate(r);
    const co = checkoutOf(s, abs);
    if (co) s.git.changed(co.projectId);
    // An open document's language server hears about the save (some lint or type-check on save).
    s.lsp?.saved(r, toPosix(relative(r, abs)));
    return { ok: true as const };
  });

  // ---------------------------------------------------------------- files opened from outside the app
  // The file manager, the command line, the macOS Dock (main/index.ts) and Files › Open file….
  router.register('files.takeOpenRequests', () => s.openFiles.take());
  router.register('files.openDialog', async () => {
    const { platform } = s;
    const paths = platform.pickFiles ? await platform.pickFiles('Open file', openDialogFilters()) : [await platform.pickFile('Open file', openDialogFilters())].filter((p): p is string => !!p);
    return s.openFiles.resolve(paths, 'dialog');
  });

  // ---------------------------------------------------------------- tree: new, rename, copy, move, delete
  // Checkouts only (never the artifact store). The entry itself is not resolved: renaming or deleting
  // a symlink acts on the link, never on what it points to; its parent folder goes through the guard.
  const entryIn = (root: string, rel: string) => {
    const r = checkoutRoot(root);
    const parts = toPosix(rel).split('/').filter((x) => x && x !== '.');
    const name = parts.pop();
    if (!name || name === '..' || parts.includes('..')) throw new IpcError('A file or folder name is required', 'invalid_input');
    if (isGitDirName(name) || hasGitDir(parts)) throw new IpcError('The .git folder is not available here', 'forbidden_path');
    const { abs: parent } = inRoot(r, parts.join('/'));
    const abs = join(parent, name);
    // Another spelling of an existing `.git` (a Windows 8.3 short name such as GIT~1): the entry's
    // long name decides. A symlink is left alone (acting on it never touches what it points to).
    if (process.platform === 'win32' && name.includes('~')) {
      const st = lstatSync(abs, { throwIfNoEntry: false });
      if (st && !st.isSymbolicLink() && isGitDirName(basename(realpathSync.native(abs)))) throw new IpcError('The .git folder is not available here', 'forbidden_path');
    }
    return { root: r, abs, parent, name, rel: toPosix(relative(r, abs)) };
  };
  const exists = (abs: string) => lstat(abs).then(
    () => true,
    () => false,
  );
  const touched = (r: string, abs: string) => {
    index.invalidate(r);
    const co = checkoutOf(s, abs);
    if (co) s.git.changed(co.projectId);
  };
  const fsError = (what: string, err: unknown) => new IpcError(`${what}: ${(err as Error).message}`, 'internal');

  // ---------------------------------------------------------------- image viewer and image tools
  router.register('files.readImage', async ({ root, path }) => {
    if (!READABLE_IMAGE_EXTS.has(imageExt(path))) throw new IpcError(`Not an image oIDE can show: ${path}`, 'invalid_input');
    // A checkout image, or one image opened from outside its projects (a `file` root).
    const { abs } = fileIn(root, path);
    const st = await stat(abs).catch(() => undefined);
    if (!st?.isFile()) throw new IpcError(`Not a file: ${path}`, 'not_found');
    if (st.size > MAX_IMAGE_BYTES) throw new IpcError(`${basename(path)} is too large to show (over ${MAX_IMAGE_BYTES / 1024 / 1024} MB)`, 'invalid_input');
    const buf = await readFile(abs);
    return { base64: buf.toString('base64'), size: buf.length };
  });

  router.register('files.writeImage', async ({ root, path, base64, overwrite }) => {
    const loose = looseImage(root, path, overwrite);
    if (loose) return loose(base64);
    const e = entryIn(root, path);
    const ext = imageExt(e.name);
    if (!WRITABLE_IMAGE_EXTS.has(ext)) throw new IpcError(`The image tools save .png, .jpg, .webp or .ico files, not ${e.name}`, 'invalid_input');
    const buf = decodeBase64(base64);
    if (!buf || buf.length > MAX_IMAGE_BYTES || !matchesImageExt(ext, buf)) throw new IpcError(`The image data does not match ${e.name}`, 'invalid_input');
    const st = await lstat(e.abs).catch(() => undefined);
    if (st && !overwrite) throw new IpcError(`A file or folder named ${e.name} already exists here`, 'conflict');
    // Replacing writes the file itself: never through a link (it could point out of the checkout).
    if (st && !st.isFile()) throw new IpcError(`${e.rel} is not a plain file`, 'conflict');
    try {
      await mkdir(e.parent, { recursive: true });
      if (!st) await writeFile(e.abs, buf, { flag: 'wx' });
      else {
        // A new file beside it, renamed over the original: the rename replaces whatever entry is
        // there (even a link swapped in meanwhile) and never writes through it.
        // It keeps the original's permissions (POSIX; a no-op on Windows).
        const tmp = join(e.parent, `.oide-${process.pid.toString(36)}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.tmp`);
        await writeFile(tmp, buf, { flag: 'wx' });
        try {
          await chmod(tmp, st.mode & 0o7777).catch(() => undefined);
          await renameRetrying(tmp, e.abs);
        } catch (err) {
          await rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
      }
    } catch (err) {
      throw fsError(`Couldn't save ${e.rel}`, err);
    }
    touched(e.root, e.abs);
    return { path: e.rel };
  });

  /**
   * An image opened from outside its projects: the tools may replace it in place (exactly that file,
   * a `file` root); saving a new file beside it is refused like any other path in its folder.
   * Undefined when `root`/`path` is not such a file, so the checkout path above applies.
   */
  function looseImage(root: string, path: string, overwrite: boolean) {
    if (!overwrite || !path || typeof root !== 'string' || !isAbsolute(root)) return undefined;
    let abs: string;
    try {
      abs = ctx.roots.assertAllowed(join(root, path), ['file']);
    } catch {
      return undefined;
    }
    return async (base64: string) => {
      const name = basename(abs);
      const ext = imageExt(name);
      if (!WRITABLE_IMAGE_EXTS.has(ext)) throw new IpcError(`The image tools save .png, .jpg, .webp or .ico files, not ${name}`, 'invalid_input');
      const buf = decodeBase64(base64);
      if (!buf || buf.length > MAX_IMAGE_BYTES || !matchesImageExt(ext, buf)) throw new IpcError(`The image data does not match ${name}`, 'invalid_input');
      const st = await lstat(abs).catch(() => undefined);
      if (!st?.isFile()) throw new IpcError(`${name} is not a plain file`, 'conflict');
      try {
        await writeFile(abs, buf);
      } catch (err) {
        throw fsError(`Couldn't save ${name}`, err);
      }
      return { path };
    };
  }

  router.register('files.create', async ({ root, path, kind }) => {
    const e = entryIn(root, path);
    if (await exists(e.abs)) throw new IpcError(`A file or folder named ${e.name} already exists here`, 'conflict');
    try {
      await mkdir(e.parent, { recursive: true });
      if (kind === 'dir') await mkdir(e.abs);
      else await writeFile(e.abs, '', { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      throw fsError(`Couldn't create ${e.rel}`, err);
    }
    touched(e.root, e.abs);
    return { ok: true as const };
  });

  router.register('files.rename', async ({ root, from, to }) => {
    const a = entryIn(root, from);
    const b = entryIn(root, to);
    if (a.abs === b.abs) return { ok: true as const };
    if (!(await exists(a.abs))) throw new IpcError(`${a.rel} no longer exists`, 'not_found');
    // A case-only rename on a case-insensitive disk is the same entry, not a clash.
    if (!samePath(a.abs, b.abs) && (await exists(b.abs))) throw new IpcError(`A file or folder named ${b.name} already exists here`, 'conflict');
    if (gitIsInside(a.abs, b.parent)) throw new IpcError(`Cannot move ${a.name} into itself`, 'invalid_input');
    try {
      await mkdir(b.parent, { recursive: true });
      await rename(a.abs, b.abs);
    } catch (err) {
      throw fsError(`Couldn't rename ${a.rel}`, err);
    }
    touched(a.root, a.abs);
    return { ok: true as const };
  });

  router.register('files.copy', async ({ fromRoot, from, toRoot, toDir, move }) => {
    const src = entryIn(fromRoot, from);
    const r = checkoutRoot(toRoot);
    const { abs: dir } = inRoot(r, toDir);
    const st = await lstat(src.abs).catch(() => undefined);
    if (!st) throw new IpcError(`${src.rel} no longer exists`, 'not_found');
    if (!(await stat(dir).catch(() => undefined))?.isDirectory()) throw new IpcError(`Not a folder: ${toDir || '/'}`, 'not_found');
    if (st.isDirectory() && gitIsInside(src.abs, dir)) throw new IpcError(`Cannot paste ${src.name} into itself`, 'invalid_input');
    const cross = !samePath(src.root, r);
    if (move && samePath(dirname(src.abs), dir)) return { path: src.rel };
    let target = join(dir, src.name);
    if (await exists(target)) {
      if (move) throw new IpcError(`A file or folder named ${src.name} already exists in ${toDir || 'the root folder'}`, 'conflict');
      target = await freeName(dir, src.name, exists);
    }
    try {
      if (move) {
        try {
          await rename(src.abs, target);
        } catch (err) {
          // Another disk (a worktree on another drive): copy, then remove the original.
          if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
          await cp(src.abs, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
          await rm(src.abs, { recursive: true, force: true });
        }
      } else {
        await cp(src.abs, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, filter: (p) => !isGitDirName(basename(p)) });
      }
    } catch (err) {
      throw fsError(`Couldn't ${move ? 'move' : 'copy'} ${src.rel}`, err);
    }
    touched(r, target);
    if (move && cross) touched(src.root, src.abs);
    return { path: toPosix(relative(r, target)) };
  });

  router.register('files.delete', async ({ root, path }) => {
    const e = entryIn(root, path);
    if (!(await exists(e.abs))) throw new IpcError(`${e.rel} no longer exists`, 'not_found');
    try {
      if (s.platform.trashItem) await s.platform.trashItem(e.abs);
      else await rm(e.abs, { recursive: true, force: true });
    } catch (err) {
      throw fsError(`Couldn't move ${e.rel} to the trash`, err);
    }
    touched(e.root, e.abs);
    return { ok: true as const };
  });

  // ---------------------------------------------------------------- quick open, search, replace
  // Roots must be a project or worktree (path guard); results echo the caller's spelling of the root.
  const checkoutRoots = (roots: string[]) => {
    const seen = new Set<string>();
    const out: Array<{ root: string; real: string }> = [];
    for (const root of roots) {
      const real = checkoutRoot(root);
      const key = process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ root, real });
    }
    return out;
  };
  const regexOf = (o: { query: string; isRegex: boolean; matchCase: boolean; wholeWord: boolean }) => {
    try {
      return buildSearchRegExp(o);
    } catch (err) {
      throw new IpcError(`Invalid regular expression: ${(err as Error).message}`, 'invalid_input');
    }
  };

  router.register('files.findByName', async ({ roots, query, limit, recent }) => {
    const rs = checkoutRoots(roots);
    return index.find({ roots: rs, query, limit, recent });
  });

  router.register('files.searchContent', ({ searchId, roots, query, isRegex, matchCase, wholeWord, include, exclude, maxResults }) => {
    regexOf({ query, isRegex, matchCase, wholeWord });
    const rs = checkoutRoots(roots);
    void search.start({ searchId, roots: rs, query, isRegex, matchCase, wholeWord, include, exclude, maxResults });
    return { ok: true as const };
  });

  router.register('files.cancelSearch', ({ searchId }) => {
    search.cancel(searchId);
    return { ok: true as const };
  });

  router.register('files.replace', async ({ files, query, isRegex, matchCase, wholeWord, replacement }) => {
    regexOf({ query, isRegex, matchCase, wholeWord });
    // Guard every path before touching any file: one bad path refuses the whole request.
    const targets: ReplaceTarget[] = files.map((f) => {
      checkoutRoot(f.root);
      const { abs } = inRoot(f.root, f.path);
      if (!f.path) throw new IpcError('A file path is required', 'invalid_input');
      return { root: f.root, path: f.path, abs, hash: f.hash, matches: f.matches };
    });
    const results = await replaceInFiles(targets, { query, isRegex, matchCase, wholeWord }, replacement);
    const projects = new Set<string>();
    for (const [i, r] of results.entries()) {
      if (r.status !== 'replaced') continue;
      const co = checkoutOf(s, targets[i]!.abs);
      if (co) projects.add(co.projectId);
    }
    for (const id of projects) s.git.changed(id);
    return { results };
  });

  // ---------------------------------------------------------------- git colours, Discard changes
  // An agent worktree compares against the merge-base with its base branch (everything the branch
  // changed); the main checkout (or any other root) against HEAD (uncommitted work), like VS Code.
  const changesBase = (r: string): string | undefined => {
    for (const a of s.agents.list()) {
      if (!a.worktreePath || !a.baseRef || !samePath(a.worktreePath, r)) continue;
      const p = s.projects.get(a.projectId);
      if (p && samePath(p.path, a.worktreePath)) continue;
      return a.baseRef;
    }
    return undefined;
  };
  const gitFailed = (err: unknown) => new IpcError((err as Error).message, 'git_failed');

  router.register('files.changes', async ({ root }) => {
    const r = checkoutRoot(root);
    const base = changesBase(r);
    try {
      const { changes, truncated } = await checkoutChanges(r, base);
      return { against: base ? ('branch' as const) : ('head' as const), changes, truncated };
    } catch (err) {
      // Not a git repo (or git missing): no colours, not an error in the tree.
      ctx.log.warn('files.changes failed', err);
      return { against: base ? ('branch' as const) : ('head' as const), changes: [], truncated: false };
    }
  });

  router.register('files.discardChanges', async ({ root, paths }) => {
    const r = checkoutRoot(root);
    const rels = paths.map((p) => {
      const rel = toPosix(p).replace(/^\.\/+/, '');
      const parts = rel.split('/');
      if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || parts.includes('..') || hasGitDir(parts)) throw new IpcError(`Not a path in this checkout: ${p}`, 'forbidden_path');
      return rel;
    });
    const base = changesBase(r);
    let reverted: string[];
    try {
      reverted = await discardCheckoutChanges(r, rels, base);
    } catch (err) {
      throw gitFailed(err);
    } finally {
      touched(r, r);
    }
    return { reverted: reverted.length, against: base ? ('branch' as const) : ('head' as const) };
  });

  router.register('files.original', async ({ root, path, oldPath }) => {
    const r = checkoutRoot(root);
    const { abs } = inRoot(r, oldPath ?? path);
    const rel = toPosix(relative(r, abs));
    if (!rel || rel.startsWith('..')) throw new IpcError(`Not a path in this checkout: ${oldPath ?? path}`, 'forbidden_path');
    const base = changesBase(r);
    const against = base ? ('branch' as const) : ('head' as const);
    try {
      const o = await originalContent(r, rel, base);
      return { kind: o.kind, content: o.kind === 'text' ? o.content : '', against };
    } catch (err) {
      // Not a git repo (or git missing): nothing to compare against.
      ctx.log.warn('files.original failed', err);
      return { kind: 'missing' as const, content: '', against };
    }
  });

  router.register('files.history', async ({ root, path }) => {
    const { root: r, abs } = inRoot(root, path);
    return fileHistory(r, toPosix(relative(r, abs)));
  });

  // Agents whose own checkout is changing the same project-relative file (from Edit/Write tool calls).
  router.register('files.editingAgents', ({ path }) => {
    const abs = ctx.roots.assertAllowed(path, ['project', 'worktree']);
    const co = checkoutOf(s, abs);
    return co ? s.agents.editing.agentsFor(abs, co) : [];
  });

  // Artifacts whose content mentions this file (its relative path, or its name when distinctive).
  router.register('files.mentionedIn', async ({ root, path }) => {
    const { root: r, abs } = inRoot(root, path);
    const rel = toPosix(relative(r, abs));
    const name = basename(rel);
    const co = checkoutOf(s, abs);
    const list = await s.artifacts.list(co ? {} : {});
    const out: ArtifactMeta[] = [];
    for (const m of list) {
      if (co && m.projectId && m.projectId !== co.projectId) continue;
      try {
        if (!existsSync(s.artifacts.dirOf(m.id))) continue;
        const { content } = await s.artifacts.read(m.id);
        if (content.includes(rel) || (name.length >= 6 && name.includes('.') && content.includes(name))) out.push(m);
      } catch {
        /* unreadable artifact */
      }
    }
    return out;
  });
}

/**
 * rename(), retried briefly on Windows: antivirus and the search indexer hold a just-written file
 * (and viewers the target) open for a moment, and MoveFileEx then fails with EPERM / EACCES / EBUSY.
 */
export async function renameRetrying(from: string, to: string, tries = process.platform === 'win32' ? 6 : 1): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await plainFs.promises.rename(from, to);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= tries || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw err;
      await new Promise((r) => setTimeout(r, 40 * i));
    }
  }
}

/** "name copy.ext", then "name copy 2.ext"... (as file managers name a pasted duplicate). */
export async function freeName(dir: string, name: string, exists: (abs: string) => Promise<boolean>): Promise<string> {
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, `${stem} copy${i === 1 ? '' : ` ${i}`}${ext}`);
    if (!(await exists(candidate))) return candidate;
  }
  throw new IpcError(`Too many copies of ${name}`, 'conflict');
}
