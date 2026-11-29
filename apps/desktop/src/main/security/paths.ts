import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, basename, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * Path guard for every file path that arrives from the renderer.
 *
 * `assertInside(root, candidate)` resolves `..`, relative segments and symlinks (for the longest
 * existing prefix of the candidate, so paths that do not exist yet can still be checked), and
 * throws unless the result sits inside `root` (or is `root` itself). Comparison is
 * case-insensitive on win32 and darwin, whose default filesystems are case-insensitive.
 */

export class PathOutsideRootError extends Error {
  readonly code = 'forbidden_path';
  constructor(
    readonly root: string,
    readonly candidate: string,
  ) {
    super(`Path is outside the allowed folder: ${candidate}`);
    this.name = 'PathOutsideRootError';
  }
}

export interface PathGuardOptions {
  /** Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

function caseInsensitive(platform: NodeJS.Platform): boolean {
  return platform === 'win32' || platform === 'darwin';
}

/** Dangling links followed before giving up (a link cycle). */
const MAX_LINK_HOPS = 40;

/** The target of `p` when it is a symlink (dangling, or realpath would have resolved it). */
function linkTarget(p: string): string | undefined {
  try {
    if (!lstatSync(p).isSymbolicLink()) return undefined;
    // A relative target is relative to the link's real folder (the kernel's view), not its lexical
    // one: under a symlinked parent, `..` climbs from where the folder really is.
    const target = resolve(realpathSync.native(dirname(p)), readlinkSync(p));
    // A junction's target can carry the `\\?\` long-path prefix; compare it like any other path.
    return /^\\\\\?\\[A-Za-z]:/.test(target) ? target.slice(4) : target;
  } catch {
    return undefined;
  }
}

/**
 * realpath of the longest existing prefix, with the non-existing tail re-appended. A dangling
 * symlink in the path is followed to its target: writing through it creates the target, so the
 * guard must check where the target is, not where the link sits.
 */
export function resolveReal(p: string): string {
  let abs = resolve(p);
  for (let hops = 0; ; hops++) {
    const tail: string[] = [];
    let cur = abs;
    let link: string | undefined;
    for (;;) {
      try {
        const real = realpathSync.native(cur);
        return tail.length ? join(real, ...tail.reverse()) : real;
      } catch {
        link = hops < MAX_LINK_HOPS ? linkTarget(cur) : undefined;
        if (link) break;
        const parent = dirname(cur);
        if (parent === cur) return abs; // nothing exists (e.g. missing drive); fall back to lexical
        tail.push(basename(cur));
        cur = parent;
      }
    }
    // The inner loop only breaks with a link target.
    const next = tail.length ? join(link!, ...tail.reverse()) : link!;
    // SEC-39: never realpath a UNC path a link points at (an SMB connection); it is outside any local root.
    if (/^[\\/]{2}/.test(next)) return next;
    abs = next;
  }
}

/**
 * True for a path segment that names the repository's `.git` folder. Windows and macOS file systems
 * are case-insensitive (`.GIT` is the same folder). Windows also ignores trailing dots and spaces and
 * opens `.git::$INDEX_ALLOCATION` (an NTFS stream spec) as the folder itself. 8.3 short names
 * (`GIT~1`) are caught by resolving the entry (realpath returns the
 * long name), see `entryIn` in handlers/files.ts.
 */
export const isGitDirName = (seg: string, platform: NodeJS.Platform = process.platform): boolean => {
  if (platform !== 'win32' && platform !== 'darwin') return seg === '.git';
  let folded = seg.toLowerCase();
  if (platform === 'win32') folded = folded.split(':')[0]!.replace(/[. ]+$/, '');
  return folded === '.git';
};

function normalizeForCompare(p: string, platform: NodeJS.Platform): string {
  let out = p;
  // Strip trailing separators except for a filesystem root ("C:\" or "/").
  while (out.length > 1 && (out.endsWith('/') || out.endsWith('\\')) && !/^[A-Za-z]:[\\/]$/.test(out)) {
    out = out.slice(0, -1);
  }
  return caseInsensitive(platform) ? out.toLowerCase() : out;
}

// SEC-39: never realpath a UNC or device path (`\\host\share`, `\\?\…`) under a local root:
// resolving it is an SMB connection that hands the user's NTLM hash to that host.
const isUnc = (p: string) => /^[\\/]{2}/.test(p);

/** True when the already-resolved `realCandidate` sits in (or is) the already-resolved `realRoot`. */
function containedIn(realRoot: string, realCandidate: string, platform: NodeJS.Platform): boolean {
  const r = normalizeForCompare(realRoot, platform);
  const c = normalizeForCompare(realCandidate, platform);
  if (c === r) return true;
  const prefix = r.endsWith(sep) || r.endsWith('/') ? r : r + sep;
  return c.startsWith(prefix);
}

/** True when `candidate` (absolute, or relative to `root`) resolves inside `root`. */
export function isInside(root: string, candidate: string, opts: PathGuardOptions = {}): boolean {
  return resolveInside(root, candidate, opts) !== null;
}

/** The candidate's real path when it resolves inside `root`, else `null`. Resolves root and candidate once each. */
function resolveInside(root: string, candidate: string, opts: PathGuardOptions): string | null {
  const platform = opts.platform ?? process.platform;
  if (!root || typeof candidate !== 'string' || candidate.includes('\0')) return null;
  if (platform === 'win32' && isUnc(candidate) && !isUnc(root)) return null;
  const realRoot = resolveReal(root);
  const realCandidate = resolveReal(isAbsolute(candidate) ? candidate : join(realRoot, candidate));
  return containedIn(realRoot, realCandidate, platform) ? realCandidate : null;
}

/**
 * Throws `PathOutsideRootError` unless `candidate` is inside `root`.
 * Returns the resolved real path, which callers should use for the actual file operation.
 */
export function assertInside(root: string, candidate: string, opts: PathGuardOptions = {}): string {
  const real = resolveInside(root, candidate, opts);
  if (real === null) throw new PathOutsideRootError(root, candidate);
  return real;
}

/**
 * Like `assertInside` but accepts any of several roots. Returns the matching root and path.
 * The candidate is resolved at most once (and only when some root may legitimately see it), each root once.
 */
export function assertInsideAny(
  roots: Iterable<string>,
  candidate: string,
  opts: PathGuardOptions = {},
): { root: string; path: string } {
  const list = [...roots];
  if (typeof candidate === 'string' && !candidate.includes('\0') && isAbsolute(candidate)) {
    const platform = opts.platform ?? process.platform;
    const candidateIsUnc = platform === 'win32' && isUnc(candidate);
    let realCandidate: string | undefined;
    for (const root of list) {
      if (!root) continue;
      if (candidateIsUnc && !isUnc(root)) continue;
      realCandidate ??= resolveReal(candidate);
      if (containedIn(resolveReal(root), realCandidate, platform)) return { root, path: realCandidate };
    }
  }
  throw new PathOutsideRootError(list.join(', '), candidate);
}
