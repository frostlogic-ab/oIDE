import { z } from 'zod';
import { PackageJsonReason, packageJsonPattern } from './package-json-rule.js';

/**
 * Paths that always need a person (ADR 0035).
 *
 * Some changes must never land without a person reading them, whatever the measured checks and a
 * reviewer agent say: the files that define the checks and the agents' own rules, and whatever the
 * project names (auth, billing, migrations). This module holds the list's sources, the gitignore-style
 * matcher; the `package.json` rule is in `package-json-rule.ts`. It is pure (no Node APIs): main computes the result
 * at submit_for_review, the renderer only reads it.
 *
 * Security: every doubt fails towards "needs a person". Paths are normalized the way Windows and macOS
 * fold names (case, `\`, trailing dots and spaces, `:` streams) before matching; a path that leaves the
 * repo or cannot be read matches on its own.
 */

/**
 * Built in, always on, cannot be removed (not stored anywhere, so nothing can drop them). The files
 * that define the checks and the agents' rules, and (ADR 0035 amendment 2026-12-02) the files that
 * change what a check runs without touching `package.json`: lockfiles, package-manager settings and
 * loaders, the other manifest formats pnpm reads, turbo's task graph and committed `node_modules`.
 */
export const BUILTIN_HUMAN_PATHS: readonly string[] = Object.freeze([
  '.oide/**',
  '.claude/**',
  '.mcp.json',
  '.agents/**',
  '.github/workflows/**',
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.yarn/',
  '.pnp.cjs',
  '.pnp.loader.mjs',
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  'bunfig.toml',
  '.bunfig.toml',
  'pnpm-workspace.yaml',
  'package.yaml',
  'package.json5',
  'turbo.json',
  'turbo.jsonc',
  'node_modules/',
]);

/** Limits for one pattern and for each list (a repo file is untrusted input). */
export const HUMAN_PATHS_LIMITS = { patternLength: 500, patterns: 200, pathLength: 4096 } as const;

/** One pattern as stored in Settings or `.oide/config.json`. */
export const HumanPathPattern = z
  .string()
  .trim()
  .min(1)
  .max(HUMAN_PATHS_LIMITS.patternLength)
  .refine((p) => !p.startsWith('!') && !p.startsWith('#'), 'A pattern can only add paths (no "!" or "#")');

/**
 * Where a match comes from. `package-json`: the `package.json` rule (`why` says which part).
 * `scripts`: the rule before 2026-12-02 (any `scripts` change), kept so older summaries still read.
 */
export const HumanPathSource = z.enum(['built-in', 'global', 'project', 'package-json', 'scripts', 'unreadable']);
export type HumanPathSource = z.infer<typeof HumanPathSource>;

/** The pattern shown for paths that cannot be matched safely. */
export const UNREADABLE_PATH = 'unusual path';

export const HumanPathMatch = z.object({
  /** Repo-relative path as git reported it (forward slashes). */
  path: z.string().max(HUMAN_PATHS_LIMITS.pathLength),
  /** The pattern that matched, as written (or `UNREADABLE_PATH`, or `package.json "<field>"`). */
  pattern: z.string().max(HUMAN_PATHS_LIMITS.patternLength),
  source: HumanPathSource,
  /** `package-json` only: which part of the file needs a person, for Review's sentence. */
  why: PackageJsonReason.optional(),
});
export type HumanPathMatch = z.infer<typeof HumanPathMatch>;

/** On `AgentSummary.needsPerson`: the submitted diff touches paths that always need a person. */
export const NeedsPerson = z.object({
  /** Files that matched (renames count once, matched by either side). */
  count: z.number().int().positive(),
  /** At most `NEEDS_PERSON_SAMPLE` of them, each with the pattern that matched. */
  sample: z.array(HumanPathMatch).max(5),
  /** `review.submittedAt` of the submission this was computed for. */
  submittedAt: z.number(),
});
export type NeedsPerson = z.infer<typeof NeedsPerson>;
export const NEEDS_PERSON_SAMPLE = 5;

/**
 * The one helper other features call: true when this agent's submitted work must not land without a
 * person (no auto-open, no auto-merge, never shown as Verified).
 */
export function needsPerson(summary: { needsPerson?: NeedsPerson | undefined } | undefined): boolean {
  return Boolean(summary?.needsPerson && summary.needsPerson.count > 0);
}

/**
 * The guarded paths in one short phrase, for every place that names them next to the gate's outcome
 * (the card comment, the Wall tile, Review, the merge confirmation): ".oide/checks.json, package.json
 * and 2 more". A check that could not read the diff has no path: "paths oIDE could not check".
 */
export function needsPersonPathsText(info: NeedsPerson): string {
  const shown = [...new Set(info.sample.map((m) => m.path).filter(Boolean))];
  if (!shown.length) return 'paths oIDE could not check';
  const more = info.count - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** A pattern with where it came from. */
export interface HumanPathRule {
  pattern: string;
  source: Exclude<HumanPathSource, 'package-json' | 'scripts' | 'unreadable'>;
}

/**
 * The effective list: built-ins, then the global list, then the project's. Lists can only add:
 * nothing in Settings or the repo removes a built-in, and nothing in the repo removes a global one.
 * Blank, comment (`#`) and negated (`!`) entries are dropped, since a negation would remove a match.
 */
export function humanPathRules(global: readonly unknown[] | undefined, project: readonly unknown[] | undefined): HumanPathRule[] {
  const out: HumanPathRule[] = BUILTIN_HUMAN_PATHS.map((pattern) => ({ pattern, source: 'built-in' }));
  const add = (list: readonly unknown[] | undefined, source: HumanPathRule['source']) => {
    for (const p of (list ?? []).slice(0, HUMAN_PATHS_LIMITS.patterns)) {
      if (typeof p !== 'string') continue;
      const t = p.trim();
      if (!t || t.length > HUMAN_PATHS_LIMITS.patternLength || t.startsWith('#') || t.startsWith('!')) continue;
      out.push({ pattern: t, source });
    }
  };
  add(global, 'global');
  add(project, 'project');
  return out;
}

/** Why a pattern typed in Settings is refused, or undefined when it is fine. */
export function humanPathPatternProblem(pattern: string): string | undefined {
  const t = pattern.trim();
  if (!t) return 'Enter a pattern';
  if (t.length > HUMAN_PATHS_LIMITS.patternLength) return `At most ${HUMAN_PATHS_LIMITS.patternLength} characters`;
  if (t.startsWith('!')) return 'Patterns can only add paths; "!" would remove them';
  if (t.startsWith('#')) return 'A pattern cannot start with "#" (that is a comment)';
  if (compilePattern(t) === undefined) return 'Unclosed "[" in the pattern';
  return undefined;
}

// ----------------------------------------------------------------------------------- normalize

/**
 * A repo-relative path folded the way the file systems we run on fold names, as lower-case segments,
 * or undefined when it cannot be matched safely (it leaves the repo, is empty, or uses a form that
 * may alias another name). `\` → `/`; `.` and `..` resolved lexically; trailing dots and spaces of a
 * segment and NTFS `:stream` suffixes dropped (Windows opens `.oide.` and `.mcp.json::$DATA` as
 * `.oide` and `.mcp.json`).
 */
export function normalizeRepoPath(path: string): string[] | undefined {
  if (typeof path !== 'string' || !path || path.length > HUMAN_PATHS_LIMITS.pathLength || path.includes('\0')) return undefined;
  const p = path.replace(/\\/g, '/');
  // Absolute paths, drive letters and UNC paths are not repo-relative.
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return undefined;
  const out: string[] = [];
  for (const raw of p.split('/')) {
    let seg = raw;
    const colon = seg.indexOf(':');
    if (colon >= 0) seg = seg.slice(0, colon);
    seg = seg.replace(/[. ]+$/, (m) => (seg === m ? m : ''));
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return undefined;
      out.pop();
      continue;
    }
    // A segment that is only dots or spaces, or an 8.3 short name (`GITHUB~1`), may alias another name.
    if (/^[. ]+$/.test(seg) || /~\d/.test(seg)) return undefined;
    out.push(seg.toLowerCase());
  }
  return out.length ? out : undefined;
}

// ------------------------------------------------------------------------------------- compile

/** One character test inside a segment: a literal, `?`, or a `[...]` class. */
type CharTest = { kind: 'lit'; ch: string } | { kind: 'any' } | { kind: 'class'; negate: boolean; ranges: Array<[string, string]> };
/** A segment: `**` (any number of segments) or a list of char tests and `*` stars. */
type SegToken = CharTest | { kind: 'star' };
export type Segment = { kind: 'globstar' } | { kind: 'seg'; tokens: SegToken[] };

const compiled = new Map<string, Segment[] | null>();

/**
 * Compile a gitignore-style pattern (lower-cased, `\` read as `/`): a pattern with no `/` except a
 * trailing one matches at any depth; otherwise it is anchored at the repo root. A match on a folder
 * covers everything inside it. Undefined for a pattern that cannot be read (unclosed `[`).
 */
export function compilePattern(pattern: string): Segment[] | undefined {
  const hit = compiled.get(pattern);
  if (hit !== undefined) return hit ?? undefined;
  const result = compileUncached(pattern);
  if (compiled.size > 2000) compiled.clear();
  compiled.set(pattern, result ?? null);
  return result;
}

function compileUncached(pattern: string): Segment[] | undefined {
  let p = pattern.trim().replace(/\\/g, '/').toLowerCase();
  p = p.replace(/\/+$/, '');
  if (!p) return undefined;
  const anchored = p.includes('/');
  p = p.replace(/^\/+/, '');
  const segs: Segment[] = [];
  if (!anchored) segs.push({ kind: 'globstar' });
  for (const raw of p.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '**') {
      if (segs.at(-1)?.kind !== 'globstar') segs.push({ kind: 'globstar' });
      continue;
    }
    const tokens = compileSegment(raw.replace(/[ ]+$/, ''));
    if (!tokens) return undefined;
    segs.push({ kind: 'seg', tokens });
  }
  // Whatever sits inside a matched folder matches too.
  if (segs.at(-1)?.kind !== 'globstar') segs.push({ kind: 'globstar' });
  return segs;
}

function compileSegment(s: string): SegToken[] | undefined {
  const out: SegToken[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '*') {
      if (out.at(-1)?.kind !== 'star') out.push({ kind: 'star' });
    } else if (c === '?') out.push({ kind: 'any' });
    else if (c === '[') {
      const end = s.indexOf(']', i + 2);
      if (end < 0) return undefined;
      let body = s.slice(i + 1, end);
      const negate = body.startsWith('!') || body.startsWith('^');
      if (negate) body = body.slice(1);
      const ranges: Array<[string, string]> = [];
      for (let j = 0; j < body.length; j++) {
        const a = body[j]!;
        if (body[j + 1] === '-' && j + 2 < body.length) {
          ranges.push([a, body[j + 2]!]);
          j += 2;
        } else ranges.push([a, a]);
      }
      out.push({ kind: 'class', negate, ranges });
      i = end;
    } else if (c === '\\' && i + 1 < s.length) out.push({ kind: 'lit', ch: s[++i]! });
    else out.push({ kind: 'lit', ch: c });
  }
  return out;
}

function charMatches(t: CharTest, ch: string): boolean {
  if (t.kind === 'lit') return t.ch === ch;
  if (t.kind === 'any') return true;
  const inRange = t.ranges.some(([a, b]) => ch >= a && ch <= b);
  return t.negate ? !inRange : inRange;
}

/**
 * Wildcard matching with one backtrack point per star: O(n·m), no regex, so a pattern from a repo
 * file cannot make matching slow. `isStar(t)` marks the units that match any run (zero or more).
 */
function wildcard<T, U>(tokens: readonly T[], items: readonly U[], isStar: (t: T) => boolean, one: (t: T, u: U) => boolean): boolean {
  let ti = 0;
  let ii = 0;
  let starT = -1;
  let starI = 0;
  while (ii < items.length) {
    if (ti < tokens.length && isStar(tokens[ti]!)) {
      starT = ti++;
      starI = ii;
    } else if (ti < tokens.length && one(tokens[ti]!, items[ii]!)) {
      ti++;
      ii++;
    } else if (starT >= 0) {
      ti = starT + 1;
      ii = ++starI;
    } else return false;
  }
  while (ti < tokens.length && isStar(tokens[ti]!)) ti++;
  return ti === tokens.length;
}

function segmentMatches(tokens: SegToken[], seg: string): boolean {
  return wildcard(tokens, [...seg], (t) => t.kind === 'star', (t, ch) => t.kind !== 'star' && charMatches(t, ch));
}

/** True when the compiled pattern matches the normalized path segments. */
function patternMatches(pattern: Segment[], segs: string[]): boolean {
  return wildcard(pattern, segs, (s) => s.kind === 'globstar', (s, seg) => s.kind === 'seg' && segmentMatches(s.tokens, seg));
}

/**
 * The first rule matching `path`, or undefined. A path that cannot be normalized matches as
 * `UNREADABLE_PATH`; a pattern that cannot be compiled matches nothing (Settings refuses it, and a
 * repo file can only add patterns, so an unreadable one cannot remove a match).
 */
export function matchHumanPath(path: string, rules: readonly HumanPathRule[]): HumanPathMatch | undefined {
  const segs = normalizeRepoPath(path);
  if (!segs) return { path, pattern: UNREADABLE_PATH, source: 'unreadable' };
  for (const r of rules) {
    const c = compilePattern(r.pattern);
    if (c && patternMatches(c, segs)) return { path, pattern: r.pattern, source: r.source };
  }
  return undefined;
}

/** A changed file: renames count on both sides. */
export interface ChangedPath {
  path: string;
  oldPath?: string | undefined;
}

/**
 * Every changed file that matches (a rename by its new path, else by its old one; the side that
 * matched is reported). `packageJson` lists the `package.json` files the package.json rule caught
 * (`packageJsonFindings`); a file a path pattern caught already is listed once, by the pattern.
 */
export function matchChangedPaths(
  files: readonly ChangedPath[],
  rules: readonly HumanPathRule[],
  packageJson: ReadonlyArray<{ path: string; why: PackageJsonReason }> = [],
): HumanPathMatch[] {
  const out: HumanPathMatch[] = [];
  const seen = new Set<string>();
  for (const f of files) {
    const m = matchHumanPath(f.path, rules) ?? (f.oldPath !== undefined ? matchHumanPath(f.oldPath, rules) : undefined);
    if (m && !seen.has(f.path)) {
      seen.add(f.path);
      out.push(m);
    }
  }
  for (const { path, why } of packageJson) {
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, pattern: packageJsonPattern(why), source: 'package-json', why });
  }
  return out;
}

/** The summary field for a list of matches, or undefined when nothing matched. */
export function needsPersonFrom(matches: readonly HumanPathMatch[], submittedAt: number): NeedsPerson | undefined {
  if (!matches.length) return undefined;
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return {
    count: matches.length,
    sample: matches.slice(0, NEEDS_PERSON_SAMPLE).map((m) => ({ ...m, path: cut(m.path, HUMAN_PATHS_LIMITS.pathLength), pattern: cut(m.pattern, HUMAN_PATHS_LIMITS.patternLength) })),
    submittedAt,
  };
}

// ---------------------------------------------------------------------------------- package.json

/** True for a path whose file name is `package.json` (any folder, any case). */
export function isPackageJson(path: string): boolean {
  const segs = normalizeRepoPath(path);
  return segs?.at(-1) === 'package.json';
}
