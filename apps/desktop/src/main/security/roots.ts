import { isAbsolute } from 'node:path';
import { assertInside, assertInsideAny, isInside, PathOutsideRootError } from './paths.js';

/**
 * `file`: one file the user opened from outside the app or through Files › Open file… while it is in
 * no project (services/open-files.ts). Unlike the folder kinds it matches only that exact file, never
 * a path under it or next to it.
 */
export type RootKind = 'project' | 'worktree' | 'artifact' | 'app-data' | 'extension' | 'file';

/**
 * The set of folders renderer-supplied paths may point into. Domain services register their
 * folders here (projects on open, worktrees on create, the artifact store on start) and remove
 * them when they go away. Handlers call `assertAllowed(path)` before touching the filesystem.
 */
export class AllowedRoots {
  private readonly roots = new Map<string, RootKind>();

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
    const entries = [...this.roots.entries()].filter(([, k]) => !kinds || kinds.includes(k));
    const folders = entries.filter(([, k]) => k !== 'file').map(([r]) => r);
    const files = entries.filter(([, k]) => k === 'file').map(([r]) => r);
    try {
      return assertInsideAny(folders, candidate).path;
    } catch (err) {
      if (!files.length || typeof candidate !== 'string' || !isAbsolute(candidate)) throw err;
      // Exactly the file: the candidate inside it and it inside the candidate means the same path.
      const file = files.find((f) => isInside(f, candidate) && isInside(candidate, f));
      if (file) return assertInside(file, candidate);
      throw new PathOutsideRootError([...folders, ...files].join(', '), candidate);
    }
  }
}
