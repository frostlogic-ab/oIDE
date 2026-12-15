import { MAX_RELATED_FILES } from './check-report.js';
import { touchesConfig, touchesSetup } from './checks-carry.js';

/**
 * Related tests only on local landing's recheck (wiki verification.md › Local landing): when the gate checks Verified
 * work again because the only change since is main merged in cleanly (`onlyBaseMergedIn`), a check that declares
 * `relatedFiles` runs its `relatedFiles.command` with the files either side changed (the branch against the merge base,
 * plus what main changed since the merge base the work was Verified on) instead of the whole check. This says when that
 * is not safe and the whole check runs instead:
 *
 * - `too-many`: more than `MAX_RELATED_FILES` files on both sides together.
 * - `setup`: `.oide/setup`, `.oide/checks.json` or a lockfile changed on either side (checks-carry.ts › touchesSetup).
 * - `config`: a build, test or lint configuration changed on either side (checks-carry.ts › touchesConfig).
 *
 * The files that remain go through `relatedFilesOf` (check-report.ts) like a delta round's: files gone from the worktree
 * are dropped, and a path unsafe in a shell line or a line too long runs the whole check too.
 */

export type RelatedWhole = 'too-many' | 'setup' | 'config';

/** What changed on either side of the merge (`baseMergedInFiles`), repository-relative. */
export interface RelatedSides {
  branch: readonly string[];
  base: readonly string[];
}

/** A file whose change on either side means the whole check runs. */
export function needsWholeCheck(path: string): 'setup' | 'config' | undefined {
  const p = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (touchesSetup(p)) return 'setup';
  return touchesConfig(p) ? 'config' : undefined;
}

/** The union of both sides' files, sorted, or why the whole check runs. */
export function relatedScope(sides: RelatedSides): { files: string[] } | { whole: RelatedWhole } {
  const all = [...new Set([...sides.branch, ...sides.base].map((p) => p.replace(/\\/g, '/')))].sort();
  if (all.length > MAX_RELATED_FILES) return { whole: 'too-many' };
  for (const p of all) {
    const why = needsWholeCheck(p);
    if (why) return { whole: why };
  }
  return { files: all };
}
