import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInside as gitIsInside, plainFs, samePath } from '@oide/git';
import type { OpenFileRequest } from '@oide/protocol';
import type { Logger } from '../ipc/router.js';
import { associationKind } from '../file-associations.js';
import { isGitDirName, isInside, resolveReal } from '../security/paths.js';
import type { AllowedRoots } from '../security/roots.js';

/**
 * Files opened from outside the app (docs/wiki/pages/file-associations.md): a double-click or Open
 * with in the file manager, `oide <file>` on the command line, a file dropped on the macOS Dock icon,
 * or Files › Open file…. A file inside a known project or agent worktree opens in that checkout; any
 * other file becomes a single-file root (`file` in AllowedRoots): exactly that file is readable and
 * writable from the renderer, never its folder or its neighbours.
 */

/** Most files one launch (or one Open file… pick) opens; the rest are ignored. */
export const MAX_FILES_PER_OPEN = 20;
/** Requests waiting for a window, at most. */
const MAX_QUEUE = 100;

export type OpenSource = 'shell' | 'dialog';

/** Projects and agent worktrees, as the checkout lookup needs them. */
export interface CheckoutSources {
  agents: { list(): ReadonlyArray<{ projectId: string; worktreePath?: string | undefined }> };
  projects: { get(id: string): { path: string } | undefined; list(): ReadonlyArray<{ id: string; path: string }> };
}

/**
 * The project (and checkout root, as stored) a path belongs to: an agent worktree first, then a
 * project folder. With `real`, roots are compared by their real path too, so a project opened through
 * a symlink, a junction or a `subst` drive still owns the real paths of its files (a realpath per
 * root: only for files opened from outside, not on every Files call).
 */
export function checkoutOf(s: CheckoutSources, abs: string, opts: { real?: boolean } = {}): { root: string; projectId: string } | undefined {
  const under = (root: string) => gitIsInside(root, abs) || (opts.real === true && gitIsInside(resolveReal(root), abs));
  for (const a of s.agents.list()) {
    if (a.worktreePath && under(a.worktreePath)) {
      const p = s.projects.get(a.projectId);
      if (p && samePath(p.path, a.worktreePath)) continue;
      return { root: a.worktreePath, projectId: a.projectId };
    }
  }
  for (const p of s.projects.list()) if (under(p.path)) return { root: p.path, projectId: p.id };
  return undefined;
}

/**
 * The file arguments of a command line (`process.argv`, or the argv of a second instance). Switches
 * (`--flag`, `-x`) are skipped, `file://` URLs (Linux desktop entries pass `%U`) become paths, other
 * URLs are dropped, relative paths resolve against `cwd`, and anything under `ignoreUnder`
 * (the app's own folder: a dev run's `electron .` passes it) is dropped. Whether each one is a file
 * is checked later, by `OpenFiles`.
 */
export function filesFromArgv(argv: readonly string[], opts: { cwd: string; ignoreUnder?: readonly string[] }): string[] {
  const out: string[] = [];
  // argv[0] is the executable.
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-') || arg.includes('\0')) continue;
    let path = arg;
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(arg)) {
      if (!/^file:\/\//i.test(arg)) continue;
      try {
        path = fileURLToPath(arg);
      } catch {
        continue; // a file URL with a host (a network share) or a malformed one
      }
    }
    const abs = isAbsolute(path) ? path : resolve(opts.cwd, path);
    if (opts.ignoreUnder?.some((dir) => dir && gitIsInside(dir, abs))) continue;
    out.push(abs);
    if (out.length >= MAX_FILES_PER_OPEN) break;
  }
  return out;
}

export interface OpenFilesDeps {
  roots: AllowedRoots;
  checkouts: CheckoutSources;
  log: Logger;
  /** Tell the window the user used last that requests wait (`files.openRequested`), and bring it forward. */
  notify(count: number): void;
  /** One `files_opened_from_outside` event per opened file. */
  track?(props: { source: OpenSource; kind: ReturnType<typeof associationKind>; in_project: boolean }): void;
  platform?: NodeJS.Platform;
}

export class OpenFiles {
  private queue: OpenFileRequest[] = [];
  /** `enqueue` calls still looking at their paths. */
  private readonly looking = new Set<Promise<OpenFileRequest[]>>();

  constructor(private readonly deps: OpenFilesDeps) {}

  /**
   * What each path opens as. Paths that are not regular files (folders, missing files), network
   * paths (SEC-39: never touch a UNC path) and anything past `MAX_FILES_PER_OPEN` are skipped.
   */
  async resolve(paths: readonly string[], source: OpenSource): Promise<OpenFileRequest[]> {
    const platform = this.deps.platform ?? process.platform;
    const out: OpenFileRequest[] = [];
    const seen = new Set<string>();
    for (const raw of paths.slice(0, MAX_FILES_PER_OPEN)) {
      if (typeof raw !== 'string' || !raw || raw.includes('\0') || !isAbsolute(raw)) continue;
      if (platform === 'win32' && /^[\\/]{2}/.test(raw)) {
        this.deps.log.warn('not opening a file on a network path');
        continue;
      }
      const real = resolveReal(raw);
      const st = await plainFs.promises.stat(real).catch(() => undefined);
      if (!st?.isFile()) continue;
      const key = platform === 'win32' || platform === 'darwin' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      const req = this.inCheckout(real) ?? this.alone(real);
      out.push(req);
      try {
        this.deps.track?.({ source, kind: associationKind(basename(real)), in_project: !req.external });
      } catch {
        /* telemetry never breaks opening a file */
      }
    }
    return out;
  }

  /** Resolve `paths` and queue them for the next window that asks (`take`). Returns how many were queued. */
  async enqueue(paths: readonly string[], source: OpenSource): Promise<number> {
    const look = this.resolve(paths, source);
    this.looking.add(look);
    let reqs: OpenFileRequest[];
    try {
      reqs = await look;
      this.queue.push(...reqs);
    } finally {
      this.looking.delete(look);
    }
    if (!reqs.length) return 0;
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    this.deps.notify(reqs.length);
    return reqs.length;
  }

  /** Whether a file waits for a window, once every path given so far was looked at. */
  async waiting(): Promise<boolean> {
    while (this.looking.size) await Promise.allSettled(this.looking);
    return this.queue.length > 0;
  }

  /** The queued requests, oldest first; the queue is emptied. */
  take(): OpenFileRequest[] {
    return this.queue.splice(0);
  }

  private inCheckout(real: string): OpenFileRequest | undefined {
    const co = checkoutOf(this.deps.checkouts, real) ?? checkoutOf(this.deps.checkouts, real, { real: true });
    if (!co || !isInside(co.root, real)) return undefined;
    const rel = relative(resolveReal(co.root), real).split('\\').join('/');
    // The Files screen never opens `.git` (git's own files, such as COMMIT_EDITMSG): those open alone.
    if (!rel || rel.startsWith('../') || rel === '..' || isAbsolute(rel) || rel.split('/').some((seg) => isGitDirName(seg))) return undefined;
    return { root: co.root, path: rel, external: false };
  }

  private alone(real: string): OpenFileRequest {
    this.deps.roots.add(real, 'file');
    return { root: dirname(real), path: basename(real), external: true };
  }
}
