import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toGit, type Repo } from './git.js';

/**
 * Merge conflicts where both sides only added lines (ADR 0038 amendment 2026-12-02, "Keep both sides").
 *
 * With parallel agents, many conflicts in a merge of the default branch are two inserts at the same spot: a
 * row at the end of a table, an entry in a list, an import, a changelog line. A conflicted hunk is
 * **add/add** when, relative to the merge base, neither side removed or changed a line there and both only
 * inserted lines. When every conflicted hunk of a merge is add/add, oIDE resolves each by keeping both sides,
 * the lines of what is merged in (the base branch) first and then the branch's own, and commits the merge.
 * Any other conflict resolves nothing: the merge is aborted and the checkout is as before.
 */

/** Long and unusual, so a line of the files themselves is never taken for a marker (also checked). */
const MARKER = 47;
const OURS = 'branch';
const BASE = 'base';
const THEIRS = 'target';
const MAX_FILES = 100;
const MAX_BYTES = 1024 * 1024;
/** What a hunk keeps for Review: lines per side and characters per line. */
const SHOWN_LINES = 40;
const SHOWN_CHARS = 300;
const SHOWN_HUNKS = 50;

/** One add/add hunk: the lines the base branch added (they come first), then the branch's own. */
export interface KeptBothHunk {
  base: string[];
  branch: string[];
  /** Lines left out of `base` / `branch` (Review shows at most `SHOWN_LINES` per side). */
  moreBase?: number;
  moreBranch?: number;
}

export interface KeptBothFile {
  path: string;
  /** Add/add hunks resolved in this file (all of them). */
  hunks: number;
  /** The hunks for Review (at most 50 over all files). */
  shown: KeptBothHunk[];
}

/** Why a conflicted merge was not resolved by keeping both sides. */
export type KeepBothRefusal =
  /** A hunk where a side changed or removed a line of the merge base. */
  | 'changed'
  /** Not a text conflict in a file both sides have (added on both, deleted, renamed, a mode or a type change, a submodule). */
  | 'not_text'
  /** Binary, a merge driver of the project's own (`.gitattributes`), not UTF-8, too large, or no newline at the end. */
  | 'unsupported'
  | 'too_many'
  /** git refused the merge, or the commit (a hook, say). */
  | 'git_failed';

export type KeepBothResult =
  | { outcome: 'resolved'; sha: string; files: KeptBothFile[]; hunks: number }
  /** git merged it without a conflict after all (nothing to resolve). */
  | { outcome: 'clean'; sha: string }
  | { outcome: 'needs_agent'; reason: KeepBothRefusal; conflicts: string[]; hunks: number; error?: string };

/** One conflicted file's diff3 text, classified. */
export type KeepBothText = { addAdd: true; text: string; hunks: KeptBothHunk[] } | { addAdd: false; hunks: number };

const strip = (l: string) => l.replace(/\r?\n$/, '');

/** Whether a line of a file could be taken for one of the conflict markers this module asks git for. */
export function hasMarkerLike(text: string): boolean {
  const re = new RegExp(`^(?:<{${MARKER}}|\\|{${MARKER}}|={${MARKER}}|>{${MARKER}})`, 'm');
  return re.test(text);
}

function lines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * Classify the output of `git merge-file -p --diff3 --marker-size=47 -L branch -L base -L target` and, when
 * every conflicted hunk is add/add (its base part is empty), resolve each by keeping both sides: the target's
 * lines (the base branch merged in) first, then the branch's. Pure.
 */
export function keepBothSides(diff3: string): KeepBothText {
  const open = `${'<'.repeat(MARKER)} ${OURS}`;
  const mid = `${'|'.repeat(MARKER)} ${BASE}`;
  const sep = '='.repeat(MARKER);
  const close = `${'>'.repeat(MARKER)} ${THEIRS}`;
  const out: string[] = [];
  const hunks: KeptBothHunk[] = [];
  let state: 'out' | 'ours' | 'base' | 'theirs' = 'out';
  let ours: string[] = [];
  let base: string[] = [];
  let theirs: string[] = [];
  let addAdd = true;
  let count = 0;
  for (const l of lines(diff3)) {
    const s = strip(l);
    if (state === 'out') {
      if (s === open) {
        state = 'ours';
        ours = [];
        base = [];
        theirs = [];
      } else out.push(l);
    } else if (state === 'ours') {
      if (s === mid) state = 'base';
      else if (s === sep) return { addAdd: false, hunks: count + 1 }; // not diff3 output: never guess
      else ours.push(l);
    } else if (state === 'base') {
      if (s === sep) state = 'theirs';
      else base.push(l);
    } else if (s === close) {
      count++;
      if (base.length) addAdd = false;
      out.push(...theirs, ...ours);
      hunks.push(shownHunk(theirs, ours));
      state = 'out';
    } else theirs.push(l);
  }
  if (state !== 'out') return { addAdd: false, hunks: count + 1 };
  return addAdd ? { addAdd: true, text: out.join(''), hunks } : { addAdd: false, hunks: count };
}

function shownHunk(theirs: string[], ours: string[]): KeptBothHunk {
  const cut = (ls: string[]) => ls.slice(0, SHOWN_LINES).map((l) => strip(l).slice(0, SHOWN_CHARS));
  return {
    base: cut(theirs),
    branch: cut(ours),
    ...(theirs.length > SHOWN_LINES ? { moreBase: theirs.length - SHOWN_LINES } : {}),
    ...(ours.length > SHOWN_LINES ? { moreBranch: ours.length - SHOWN_LINES } : {}),
  };
}

/** `git ls-files -u -z` → per path its stages (`1` base, `2` ours, `3` theirs) with mode and blob. */
export function parseUnmerged(out: string): Map<string, Map<number, { mode: string; oid: string }>> {
  const by = new Map<string, Map<number, { mode: string; oid: string }>>();
  for (const e of out.split('\0')) {
    const m = /^(\d{6}) ([0-9a-f]{40,64}) ([123])\t([\s\S]+)$/.exec(e);
    if (!m) continue;
    let s = by.get(m[4]!);
    if (!s) by.set(m[4]!, (s = new Map()));
    s.set(Number(m[3]), { mode: m[1]!, oid: m[2]! });
  }
  return by;
}

/** `git check-attr -z merge text -- …` → paths whose attributes rule out a line merge of our own. */
export function attrRefusals(out: string): Set<string> {
  const refused = new Set<string>();
  const parts = out.split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const [path, attr, value] = [parts[i]!, parts[i + 1]!, parts[i + 2]!];
    if (attr === 'merge' && !['unspecified', 'set', 'text'].includes(value)) refused.add(path);
    if (attr === 'text' && value === 'unset') refused.add(path);
  }
  return refused;
}

const REGULAR = new Set(['100644', '100755']);

/**
 * Merge `ref` into the branch checked out in `repo` (`git merge --no-ff --no-commit`). When it conflicts and
 * every conflicted hunk is add/add, each is resolved by keeping both sides (`ref`'s lines first, then the
 * branch's) and the merge is committed with `message` and `trailers`. Otherwise (or when anything fails) the
 * merge is aborted and the checkout is exactly as before: `needs_agent`. Never a rebase, never a push.
 *
 * The caller makes sure nothing is uncommitted in the checkout first.
 */
export async function mergeKeepingBothSides(repo: Repo, ref: string, opts: { message: string; trailers?: string[] }): Promise<KeepBothResult> {
  const git = toGit(repo);
  const fail = (reason: KeepBothRefusal, conflicts: string[] = [], hunks = 0, error?: string): KeepBothResult => ({ outcome: 'needs_agent', reason, conflicts, hunks, ...(error ? { error } : {}) });
  if (await git.test(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])) return fail('git_failed', [], 0, 'A merge is already in progress in this checkout.');
  if (!(await git.revParse(ref))) return fail('git_failed', [], 0, `Unknown ref: ${ref}`);
  const messages = [opts.message, ...(opts.trailers ?? []).map((t) => t.replace(/[\r\n]+/g, ' ').trim()).filter(Boolean)];
  const commitArgs = messages.flatMap((m) => ['-m', m]);
  const r = await git.run(['merge', '--no-ff', '--no-commit', '--no-edit', '--end-of-options', ref], { okExitCodes: [0, 1, 2, 128] });
  const inMerge = await git.test(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
  if (!inMerge) {
    const detail = (r.stderr || r.stdout).trim().split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).slice(0, 4).join(' ');
    return fail('git_failed', [], 0, detail || `git merge exited with ${r.exitCode}`);
  }
  const abort = async (reason: KeepBothRefusal, conflicts: string[], hunks: number, error?: string): Promise<KeepBothResult> => {
    // HEAD has not moved (`--no-commit`): this puts back its tree and index.
    await git.run(['merge', '--abort'], { okExitCodes: [0, 1, 128] });
    return fail(reason, conflicts, hunks, error);
  };
  const conflicts = (await git.out(['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean).sort();
  if (!conflicts.length) {
    const c = await git.run(['commit', '--no-edit', ...commitArgs], { okExitCodes: [0, 1, 128] });
    if (c.exitCode !== 0) return abort('git_failed', [], 0, firstLines(c));
    return { outcome: 'clean', sha: (await git.revParse('HEAD')) ?? '' };
  }
  if (conflicts.length > MAX_FILES) return abort('too_many', conflicts, 0);
  const stages = parseUnmerged(await git.out(['ls-files', '-u', '-z']));
  // Every conflicted path is a text conflict in a regular file all three sides have, in one mode.
  const refused = await textConflicts(git, conflicts, stages);
  if (refused) return abort(refused, conflicts, 0);

  const texts = await keepBothTexts(git, conflicts, stages);
  if (!texts.ok) return await abort(texts.reason, conflicts, texts.hunks, texts.error);
  const { resolved, total } = texts;
  try {
    for (const f of resolved) {
      const oid = (await git.run(['hash-object', '-w', '--stdin', '--no-filters'], { input: f.text })).stdout.trim();
      await git.run(['update-index', '--cacheinfo', `${f.mode},${oid},${f.path}`]);
      await git.run(['checkout-index', '-f', '--', f.path]);
    }
    const left = (await git.out(['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
    if (left.length) return await abort('git_failed', conflicts, total, 'Conflicts were left after keeping both sides.');
    const c = await git.run(['commit', '--no-edit', ...commitArgs], { okExitCodes: [0, 1, 128] });
    if (c.exitCode !== 0) return await abort('git_failed', conflicts, total, firstLines(c));
    const sha = (await git.revParse('HEAD')) ?? '';
    let budget = SHOWN_HUNKS;
    const out: KeptBothFile[] = resolved.map((f) => {
      const shown = f.hunks.slice(0, Math.max(0, budget));
      budget -= shown.length;
      return { path: f.path, hunks: f.hunks.length, shown };
    });
    return { outcome: 'resolved', sha, files: out, hunks: total };
  } catch (err) {
    return await abort('git_failed', conflicts, 0, (err as Error).message);
  }
}

type Stages = ReturnType<typeof parseUnmerged>;
type KeptText = { path: string; mode: string; text: string; hunks: KeptBothHunk[] };

/** Every conflicted path is a text conflict in a regular file all three sides have, in one mode, with no merge attribute of its own. */
async function textConflicts(git: ReturnType<typeof toGit>, conflicts: readonly string[], stages: Stages): Promise<KeepBothRefusal | undefined> {
  for (const path of conflicts) {
    const s = stages.get(path);
    const [b, o, t] = [s?.get(1), s?.get(2), s?.get(3)];
    if (!b || !o || !t || !REGULAR.has(o.mode) || o.mode !== t.mode || o.mode !== b.mode) return 'not_text';
  }
  const attrs = await git.run(['check-attr', '-z', 'merge', 'text', '--', ...conflicts], { okExitCodes: [0, 1, 128] });
  if (attrs.exitCode !== 0 || [...attrRefusals(attrs.stdout)].length) return 'unsupported';
  return undefined;
}

/**
 * Each conflicted file's three blobs (`stages`) merged with `git merge-file --diff3` in a temporary folder, and resolved by
 * keeping both sides when every hunk is add/add. Reads blobs only: the checkout and its index are not touched.
 */
async function keepBothTexts(
  git: ReturnType<typeof toGit>,
  conflicts: readonly string[],
  stages: Stages,
): Promise<{ ok: true; resolved: KeptText[]; total: number } | { ok: false; reason: KeepBothRefusal; hunks: number; error?: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'oide-keepboth-'));
  const resolved: KeptText[] = [];
  let total = 0;
  try {
    for (const path of conflicts) {
      const s = stages.get(path)!;
      const blobs: string[] = [];
      for (const n of [2, 1, 3]) {
        const oid = s.get(n)!.oid;
        const size = Number((await git.out(['cat-file', '-s', oid])).trim());
        if (!Number.isFinite(size) || size > MAX_BYTES) return { ok: false, reason: 'unsupported', hunks: total };
        blobs.push(await git.out(['cat-file', 'blob', oid]));
      }
      // Text git can line-merge, that survives a round trip through a string, with a newline at the end.
      if (blobs.some((t) => t.includes('\0') || t.includes('�') || (t.length > 0 && !t.endsWith('\n')) || hasMarkerLike(t))) return { ok: false, reason: 'unsupported', hunks: total };
      const files = ['ours', 'base', 'theirs'].map((n) => join(dir, n));
      await Promise.all(files.map((f, i) => writeFile(f, blobs[i]!, 'utf8')));
      const m = await git.run(['merge-file', '-p', '--diff3', `--marker-size=${MARKER}`, '-L', OURS, '-L', BASE, '-L', THEIRS, ...files], { okExitCodes: range(0, 127) });
      const k = keepBothSides(m.stdout);
      if (!k.addAdd) return { ok: false, reason: 'changed', hunks: total + k.hunks };
      // git saw a conflict merge-file does not: never guess.
      if (!k.hunks.length) return { ok: false, reason: 'changed', hunks: total };
      total += k.hunks.length;
      resolved.push({ path, mode: s.get(2)!.mode, text: k.text, hunks: k.hunks });
    }
    return { ok: true, resolved, total };
  } catch (err) {
    return { ok: false, reason: 'git_failed', hunks: 0, error: (err as Error).message };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Read-only: would merging `theirs` into `ours` be resolved by keeping both sides (`mergeKeepingBothSides`, same rules)?
 * True only when `git merge-tree --write-tree` predicts conflicts and every conflicted hunk is add/add. Nothing in the
 * checkout, its index or its refs is touched: the verification gate asks it while the checks may run there. False when
 * it merges cleanly, when a hunk is not add/add, and when git cannot tell (git older than 2.38).
 */
export async function keepBothWouldResolve(repo: Repo, ours: string, theirs: string): Promise<boolean> {
  const git = toGit(repo);
  try {
    const r = await git.run(['merge-tree', '--write-tree', '-z', '--end-of-options', ours, theirs], { okExitCodes: [0, 1], env: { GIT_OPTIONAL_LOCKS: '0' } });
    if (r.exitCode !== 1) return false;
    // `<tree>\0`, then `<mode> <oid> <stage>\t<path>\0` per conflicted stage (as `git ls-files -u -z`), then an empty entry.
    const parts = r.stdout.split('\0');
    const end = parts.indexOf('', 1);
    const stages = parseUnmerged(parts.slice(1, end < 0 ? parts.length : end).join('\0'));
    const conflicts = [...stages.keys()].sort();
    if (!conflicts.length || conflicts.length > MAX_FILES) return false;
    if (await textConflicts(git, conflicts, stages)) return false;
    return (await keepBothTexts(git, conflicts, stages)).ok;
  } catch {
    return false;
  }
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function firstLines(r: { stderr: string; stdout: string; exitCode: number }): string {
  const detail = (r.stderr || r.stdout).trim().split(/\r?\n/).filter((l) => l && !/^hint:/.test(l)).slice(0, 4).join(' ');
  return detail || `git exited with ${r.exitCode}`;
}

/** The conflict marker size oIDE asks `git merge-file` for (tests build diff3 text with it). */
export const KEEP_BOTH_MARKER_SIZE = MARKER;
