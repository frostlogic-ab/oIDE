import { isAbsolute } from 'node:path';
import { assertInsideAny, PathOutsideRootError, resolveReal } from './paths.js';

/**
 * `file`: one file the user opened from outside the app or through Files › Open file… while it is in
 * no project (services/open-files.ts). Unlike the folder kinds it matches only that exact file, never
 * a path under it or next to it. It is stored as its real path when added and never resolved again,
 * so a file swapped for a symlink later does not lead anywhere else.
 */
export type RootKind = 'project' | 'worktree' | 'artifact' | 'app-data' | 'extension' | 'file';

const caseInsensitive = () => process.platform === 'win32' || process.platform === 'darwin';
const fileKey = (p: string) => (caseInsensitive() ? p.toLowerCase() : p);

/**
 * The set of folders renderer-supplied paths may point into. Domain services register their
 * folders here (projects on open, worktrees on create, the artifact store on start) and remove
 * them when they go away. Handlers call `assertAllowed(path)` before touching the filesystem.
 */
export class AllowedRoots {
  private readonly roots = new Map<string, RootKind>();

  /** A `file` root must be a real path (`resolveReal`); folders may be any spelling. */
  add(root: string, kind: RootKind): void {
    this.roots.set(root, kind);
  }

  remove(root: string): void {
    this.roots.delete(root);
  }

  list(kind?: RootKind): string[] {
    return [...this.roots.entries()].filter(([, k]) => !kind || k === kind).map(([r]) => r);
  }

  /** Returns the resolved real path, or throws `PathOutsideRootError`. */
  assertAllowed(candidate: string, kinds?: RootKind[]): string {
    return this.resolve(candidate, kinds).path;
  }

  /**
   * The registered root `candidate` sits in (as registered) and the candidate's resolved real path,
   * or throws `PathOutsideRootError`.
   */
  resolve(candidate: string, kinds?: RootKind[]): { root: string; path: string } {
    const entries = [...this.roots.entries()].filter(([, k]) => !kinds || kinds.includes(k));
    const folders = entries.filter(([, k]) => k !== 'file').map(([r]) => r);
    const files = entries.filter(([, k]) => k === 'file').map(([r]) => r);
    try {
      return assertInsideAny(folders, candidate);
    } catch (err) {
      if (!files.length || typeof candidate !== 'string' || !isAbsolute(candidate) || candidate.includes('\0')) throw err;
      // SEC-39: never resolve a UNC or device path (that connects to the host).
      if (process.platform === 'win32' && /^[\\/]{2}/.test(candidate)) throw err;
      const real = resolveReal(candidate);
      const file = files.find((f) => fileKey(f) === fileKey(real));
      if (file) return { root: file, path: real };
      throw new PathOutsideRootError([...folders, ...files].join(', '), candidate);
    }
  }
}
