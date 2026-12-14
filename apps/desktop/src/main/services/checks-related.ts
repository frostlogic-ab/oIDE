import { posix } from 'node:path';
import { RERUN_FILES_PLACEHOLDER } from '@oide/protocol';
import { touchesSetup } from './checks-carry.js';

/**
 * Related tests only (wiki verification.md › Local landing): when the gate checks Verified work again because the only
 * change since is main merged in cleanly (`onlyBaseMergedIn`), a check that declares `relatedFiles` runs its
 * `relatedFiles.command` with the files either side changed (the branch against the merge base, plus what main changed
 * since the merge base the work was Verified on) instead of the whole check. This says when that is not safe and the
 * whole check runs instead:
 *
 * - `too-many`: more than `RELATED_MAX_FILES` files, or a command line longer than `RELATED_MAX_COMMAND` (cmd.exe
 *   takes 8191 characters).
 * - `setup`: `.oide/setup`, `.oide/checks.json` or a lockfile changed (checks-carry.ts › touchesSetup).
 * - `config`: a file that decides which tests run or how they resolve imports: `package.json`, `tsconfig*.json`,
 *   `vitest.config.*`, `vitest.workspace.*`, `vite.config.*` (any folder).
 * - `unsafe`: a path oIDE would not put into a shell line (spaces, quotes, anything but plain path characters).
 * - `none`: no file left that exists in the worktree.
 */

export const RELATED_MAX_FILES = 200;
export const RELATED_MAX_COMMAND = 7000;

export type RelatedWhole = 'too-many' | 'setup' | 'config' | 'unsafe' | 'none';

/** What changed on either side of the merge (`baseMergedInFiles`), repository-relative. */
export interface RelatedSides {
  branch: readonly string[];
  base: readonly string[];
}

/** A path oIDE puts into a shell line as it is (the same characters as failing test files, check-report.ts). */
const SAFE_PATH = /^[A-Za-z0-9_@+][A-Za-z0-9._@+-]*(?:\/[A-Za-z0-9._@+-]+)*$/;

const CONFIG = [/^package\.json$/, /^tsconfig.*\.json$/, /^vitest\.config\./, /^vitest\.workspace\./, /^vite\.config\./];

/** A file whose change means the whole check runs: setup, lockfiles, the checks list, or a test or build config. */
export function needsWholeCheck(path: string): 'setup' | 'config' | undefined {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (touchesSetup(p)) return 'setup';
  const name = posix.basename(p);
  return CONFIG.some((r) => r.test(name)) ? 'config' : undefined;
}

/** `relatedFiles.command` with the files, space-separated. */
export function relatedCommand(template: string, files: readonly string[]): string {
  return template.split(RERUN_FILES_PLACEHOLDER).join(files.join(' '));
}

/**
 * The files a related run passes, or why the whole check runs. `exists`: whether a path is in the worktree now (a file
 * deleted on either side has no tests of its own to find; its importers changed too, or they would not build).
 */
export function relatedScope(sides: RelatedSides, exists: (path: string) => boolean): { files: string[] } | { whole: RelatedWhole } {
  const all = [...new Set([...sides.branch, ...sides.base].map((p) => p.replace(/\\/g, '/')))].sort();
  if (all.length > RELATED_MAX_FILES) return { whole: 'too-many' };
  for (const p of all) {
    const why = needsWholeCheck(p);
    if (why) return { whole: why };
  }
  const files = all.filter(exists);
  if (!files.length) return { whole: 'none' };
  if (files.some((p) => !SAFE_PATH.test(p))) return { whole: 'unsafe' };
  return { files };
}
