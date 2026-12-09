import { CASE_INSENSITIVE } from '@oide/git';

/**
 * Overlap-aware dispatch (autopilot.md › Cards that touch different files first): the files a card's
 * body names, and which eligible card to start so parallel agents touch different files. Pure: no git,
 * no board reads. Costs no tokens; it only reorders cards of the same priority.
 */

/** Fenced code blocks (their contents are code, not file references). */
const FENCE = /```[\s\S]*?```/g;
/** Inline code spans on one line. */
const INLINE = /`([^`\n]+)`/g;
/** What a repo path may contain: letters, digits, `_`, `.`, `-` and `/` (no spaces, no shell syntax). */
const PATH_CHARS = /^[\w.\-/]+$/;
/** A file name's extension: all lower or all upper case, starting with a letter (`ts`, `json`, `MD`). */
const EXT = /\.(?:[a-z][a-z0-9]{0,7}|[A-Z][A-Z0-9]{0,7})$/;

/** A backticked token as a repo path, or undefined when it does not look like one. */
export function asRepoPath(token: string): string | undefined {
  let t = token.trim().replace(/\\/g, '/');
  // `src/a.ts:42` and `src/a.ts:42:7` name the file.
  t = t.replace(/:\d+(?::\d+)?$/, '');
  while (t.startsWith('./')) t = t.slice(2);
  if (!t || t.length > 300 || !PATH_CHARS.test(t) || !/[a-z]/i.test(t)) return undefined;
  if (t.startsWith('/') || t.startsWith('-') || t.includes('//') || t.split('/').some((s) => s === '..')) return undefined;
  // A directory (`packages/git/`): it overlaps every file under it.
  if (t.endsWith('/')) return t.length > 1 && t.includes('/') ? t : undefined;
  const last = t.slice(t.lastIndexOf('/') + 1);
  // A file: a name with an extension (`git.ts`, `docs/wiki/index.md`), or a path in a dot folder
  // (`.oide/setup`). Other slashed words without one are branches and packages (`origin/main`).
  if (last.lastIndexOf('.') > 0 && EXT.test(last)) return t;
  if (t.startsWith('.') && t.includes('/') && !last.endsWith('.')) return t;
  return undefined;
}

/** A changed file's path as `cardFiles` gives them: forward slashes, case-folded where the file system is. */
export function foldPath(path: string, caseInsensitive = CASE_INSENSITIVE): string {
  const p = path.replace(/\\/g, '/');
  return caseInsensitive ? p.toLowerCase() : p;
}

/**
 * The repo paths a card's body names: backticked tokens that look like paths (`src/a.ts`,
 * `packages/git/src/overlaps.ts`, `git.ts`), never code like `git merge` or `pnpm test`. Case-folded
 * where the file system is (like `intersectChangedFiles`), deduplicated, in order of appearance.
 */
export function cardFiles(body: string | undefined, caseInsensitive = CASE_INSENSITIVE): string[] {
  if (!body) return [];
  const out = new Set<string>();
  for (const m of body.replace(FENCE, ' ').matchAll(INLINE)) {
    const p = asRepoPath(m[1]!);
    if (p) out.add(foldPath(p, caseInsensitive));
    if (out.size >= 200) break;
  }
  return [...out];
}

/**
 * Two named paths touch the same file: equal, one a directory holding the other, or one a shorter
 * form of the other on a folder boundary (`git.ts` and `packages/git/src/git.ts`, `src/a.ts` and
 * `apps/desktop/src/a.ts`). Both already case-folded the same way.
 */
export function pathsOverlap(a: string, b: string): boolean {
  if (a === b) return true;
  const under = (dir: string, p: string) => p.startsWith(dir) || p.includes(`/${dir}`);
  if (a.endsWith('/') && under(a, b)) return true;
  if (b.endsWith('/') && under(b, a)) return true;
  return b.endsWith(`/${a}`) || a.endsWith(`/${b}`);
}

/** The named files of `files` that touch a file of `busy` (empty: no overlap). */
export function overlappingFiles(files: readonly string[], busy: readonly string[]): string[] {
  if (!files.length || !busy.length) return [];
  return files.filter((f) => busy.some((b) => pathsOverlap(f, b)));
}

export interface OverlapPick<T> {
  /** The card to start. */
  pick: T;
  /** It is not the first in order: cards of its priority before it were passed over. */
  reordered: boolean;
  /** The cards passed over, with the busy files each one names (for the debug log). */
  passed: Array<{ card: T; files: string[] }>;
}

/**
 * Among eligible cards in start order, the first whose named files do not touch `busy` (files that
 * running work names or changes, case-folded like `cardFiles`). Only cards of the first card's priority
 * are considered, so a P0 is never skipped for a P1; a card that names no files never overlaps; when
 * every card of that priority overlaps, the first one starts as before (never hold the line).
 */
export function pickLeastOverlapping<T>(
  ordered: readonly T[],
  opts: { rank(card: T): number; files(card: T): readonly string[]; busy: readonly string[] },
): OverlapPick<T> | undefined {
  const first = ordered[0];
  if (first === undefined) return undefined;
  if (!opts.busy.length) return { pick: first, reordered: false, passed: [] };
  const rank = opts.rank(first);
  const passed: Array<{ card: T; files: string[] }> = [];
  for (const card of ordered) {
    if (opts.rank(card) !== rank) break;
    const hit = overlappingFiles(opts.files(card), opts.busy);
    if (!hit.length) return { pick: card, reordered: card !== first, passed };
    passed.push({ card, files: hit });
  }
  return { pick: first, reordered: false, passed: [] };
}
