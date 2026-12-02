import { createHash } from 'node:crypto';
import { isSafeRef, toGit, type Git, type Repo } from './git.js';
import { parseMergeTree } from './merge.js';

const SHA = /^[0-9a-f]{40,64}$/;
const ENV = { GIT_OPTIONAL_LOCKS: '0' };

/**
 * Whether the only change to a checkout since `fromTree` is a clean merge of its base branch (ADR 0036,
 * "Re-verify on its own"): HEAD is a merge commit whose first parent is the work as it was (`fromTree`)
 * and whose second parent is on `base` (or `origin/<base>`); git merges the two without a conflict into
 * exactly HEAD's tree (no conflict resolved, nothing edited in the merge); nothing is uncommitted
 * (`currentTree`, the worktree fingerprint now, is HEAD's tree); and the branch's own diff against the
 * merge base is unchanged, line numbers and blob ids aside (`branchDiffKey`). Then the reviewer's verdict
 * on the work still holds and only the checks need to run again.
 *
 * Anything else, including a git that cannot answer (`merge-tree --write-tree` needs git 2.38), is false:
 * the caller runs the whole gate.
 */
export async function onlyBaseMergedIn(repo: Repo, opts: { fromTree: string; currentTree: string; base: string }): Promise<boolean> {
  if (!SHA.test(opts.fromTree) || !SHA.test(opts.currentTree)) return false;
  const git = toGit(repo);
  const m = await baseMerge(git, { reviewed: opts.fromTree, base: opts.base });
  if (!m || m.headTree !== opts.currentTree) return false;
  const merged = await git.run(['merge-tree', '--write-tree', '--no-messages', '--end-of-options', m.ours, m.theirs], { env: ENV, okExitCodes: [0, 1] });
  if (merged.exitCode !== 0 || merged.stdout.split('\n')[0]!.trim() !== m.headTree) return false;
  const oldBase = (await git.out(['merge-base', '--end-of-options', m.ours, m.theirs], { env: ENV })).trim();
  if (!SHA.test(oldBase)) return false;
  const diff = (from: string, to: string) => git.out(['diff', '--no-ext-diff', '--no-color', '--no-renames', '--binary', '--end-of-options', from, to], { env: ENV });
  const [before, after] = await Promise.all([diff(oldBase, m.ours), diff(m.theirs, m.head)]);
  return branchDiffKey(before) === branchDiffKey(after);
}

/**
 * HEAD as a merge of the base branch into reviewed work: HEAD has exactly two parents, the first (`ours`)
 * has the tree of `reviewed` (a commit or a tree) and the second (`theirs`) is on `base` (or
 * `origin/<base>`). Undefined otherwise.
 */
async function baseMerge(git: Git, opts: { reviewed: string; base: string }): Promise<{ head: string; ours: string; theirs: string; headTree: string } | undefined> {
  if (!SHA.test(opts.reviewed) || !isSafeRef(opts.base)) return undefined;
  const line = (await git.out(['rev-list', '--parents', '-n', '1', 'HEAD'], { env: ENV })).trim().split(/\s+/);
  if (line.length !== 3 || !line.every((s) => SHA.test(s))) return undefined;
  const [head, ours, theirs] = line as [string, string, string];
  const treeOf = async (rev: string) => (await git.run(['rev-parse', '--verify', '--quiet', `${rev}^{tree}`], { env: ENV, okExitCodes: [0, 1] })).stdout.trim();
  const [headTree, oursTree, reviewedTree] = await Promise.all([treeOf(head), treeOf(ours), treeOf(opts.reviewed)]);
  if (!SHA.test(headTree) || !SHA.test(reviewedTree) || oursTree !== reviewedTree) return undefined;
  const bases = [opts.base, ...(opts.base.includes('/') ? [] : [`origin/${opts.base}`])];
  for (const b of bases) {
    if (await git.test(['merge-base', '--is-ancestor', '--end-of-options', theirs, b], { env: ENV })) return { head, ours, theirs, headTree };
  }
  return undefined;
}

/**
 * A key of a diff that ignores where its hunks sit: blob ids (`index` lines) and the line numbers of hunk
 * headers are dropped, the rest (files, context, changed lines) is kept. Like `git patch-id --stable`.
 */
export function branchDiffKey(diff: string): string {
  const h = createHash('sha256');
  for (const l of diff.split('\n')) {
    if (l.startsWith('index ')) continue;
    h.update(l.startsWith('@@') ? l.replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/, '@@') : l);
    h.update('\n');
  }
  return h.digest('hex');
}

/** One conflicted hunk of a merge of the base and how it was resolved (`resolvedBaseMerge`). */
export interface ResolvedHunk {
  /** First line of the resolution in the merged file (1-based). */
  line: number;
  /** The branch's side. */
  ours: string;
  /** The common ancestor's lines, when git wrote them. */
  ancestor?: string;
  /** The base branch's side. */
  theirs: string;
  /** What the merge commit has in its place (may be empty). */
  result: string;
}

export interface ResolvedFile {
  path: string;
  hunks: ResolvedHunk[];
}

/** A merge of the base whose only edits are the resolutions of its conflicted hunks. */
export interface BaseMergeResolution {
  /** The merge commit (HEAD). */
  head: string;
  /** Its first parent: the reviewed work. */
  reviewedCommit: string;
  files: ResolvedFile[];
}

/**
 * Whether the only change since `reviewed` (a commit or tree) is a merge of the base branch with resolved
 * conflicts and nothing else (ADR 0036, "Resolution review"): HEAD is a merge whose first parent has the
 * reviewed tree and whose second parent is on `base`; `git merge-tree --write-tree` of the two parents
 * reports line-by-line conflicts; and HEAD's tree differs from the tree merge-tree writes (conflict markers
 * and all) only inside the conflicted hunks. Every other file, every mode and every line git merged on its
 * own is exactly as git merged it. Then the conflicted hunks, both sides and the chosen result, come back.
 *
 * Undefined for anything else: a clean merge (`onlyBaseMergedIn`), an edit outside a conflicted hunk, a
 * conflict that is not line by line (binary, submodule, modify/delete, rename), uncommitted work
 * (`current`, the work's fingerprint now, must be HEAD or its tree), or a git that cannot answer. The
 * caller then reviews the whole branch.
 */
export async function resolvedBaseMerge(repo: Repo, opts: { reviewed: string; current: string; base: string }): Promise<BaseMergeResolution | undefined> {
  const git = toGit(repo);
  const m = await baseMerge(git, opts).catch(() => undefined);
  if (!m || (opts.current !== m.head && opts.current !== m.headTree)) return undefined;
  // zdiff3: the conflict regions git shows by default, with the common ancestor's lines too.
  const r = await git
    .run(['-c', 'merge.conflictStyle=zdiff3', 'merge-tree', '--write-tree', '-z', '--end-of-options', m.ours, m.theirs], { env: ENV, okExitCodes: [0, 1] })
    .catch(() => undefined);
  if (!r || r.exitCode !== 1) return undefined;
  const parsed = parseMergeTree(r.stdout);
  if (!parsed.tree || !SHA.test(parsed.tree) || !parsed.files.length || parsed.submodules.length || parsed.binary.length) return undefined;
  const conflicted = new Set(parsed.files);
  // Every difference between git's merge and the merge commit: a conflicted file, modified, same mode.
  const raw = (await git.out(['diff-tree', '-r', '-z', '--no-renames', '--end-of-options', parsed.tree, m.headTree], { env: ENV })).split('\0');
  const changed = new Set<string>();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const meta = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ (\w)/.exec(raw[i]!);
    if (!meta) break;
    const path = raw[i + 1]!;
    if (!conflicted.has(path) || meta[1] !== meta[2] || meta[3] !== 'M') return undefined;
    changed.add(path);
  }
  const blob = async (tree: string, path: string) => {
    const t = await git.run(['cat-file', 'blob', `${tree}:${path}`], { env: ENV, okExitCodes: [0, 128] });
    return t.exitCode === 0 ? t.stdout : undefined;
  };
  const files: ResolvedFile[] = [];
  for (const path of parsed.files) {
    const merged = await blob(parsed.tree, path);
    const resolved = changed.has(path) ? await blob(m.headTree, path) : merged;
    if (merged === undefined || resolved === undefined) return undefined;
    const hunks = matchResolution(merged, resolved);
    if (!hunks?.length) return undefined;
    files.push({ path, hunks });
  }
  return { head: m.head, reviewedCommit: m.ours, files };
}

const OPEN = /^<{7}(?: |\r?\n?$)/;
const ANCESTOR = /^\|{7}(?: |\r?\n?$)/;
const SPLIT = /^={7}\r?\n?$/;
const CLOSE = /^>{7}(?: |\r?\n?$)/;

interface Conflict {
  ours: string[];
  ancestor?: string[];
  theirs: string[];
}

/**
 * Split a file git merged with conflict markers into the runs of lines it merged on its own (`clean`, one
 * more than there are conflicts) and its conflicts. Lines keep their line endings. Undefined when the
 * markers do not nest the way git writes them.
 */
export function parseConflicts(text: string): { clean: string[][]; conflicts: Conflict[] } | undefined {
  const clean: string[][] = [[]];
  const conflicts: Conflict[] = [];
  let state: 'clean' | 'ours' | 'ancestor' | 'theirs' = 'clean';
  let cur: Conflict = { ours: [], theirs: [] };
  const marker = (l: string) => ANCESTOR.test(l) || SPLIT.test(l) || CLOSE.test(l);
  for (const l of splitLines(text)) {
    if (state === 'clean') {
      if (OPEN.test(l)) {
        state = 'ours';
        cur = { ours: [], theirs: [] };
      } else if (marker(l)) return undefined;
      else clean[clean.length - 1]!.push(l);
    } else if (OPEN.test(l)) return undefined;
    else if (state === 'ours' && ANCESTOR.test(l)) {
      state = 'ancestor';
      cur.ancestor = [];
    } else if ((state === 'ours' || state === 'ancestor') && SPLIT.test(l)) state = 'theirs';
    else if (state === 'theirs' && CLOSE.test(l)) {
      conflicts.push(cur);
      clean.push([]);
      state = 'clean';
    } else if (marker(l)) return undefined;
    else if (state === 'ours') cur.ours.push(l);
    else if (state === 'ancestor') cur.ancestor!.push(l);
    else cur.theirs.push(l);
  }
  return state === 'clean' ? { clean, conflicts } : undefined;
}

/** Lines with their line endings, so a file is exactly the join of its lines. */
function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/**
 * The resolution of each conflict, when `resolved` is `merged` (a file with conflict markers) with only its
 * conflict regions replaced: every line git merged on its own is there, unchanged and in order. Undefined
 * otherwise (an edit outside the conflicts), or when `merged` has no conflict markers.
 */
export function matchResolution(merged: string, resolved: string): ResolvedHunk[] | undefined {
  const p = parseConflicts(merged);
  if (!p || !p.conflicts.length) return undefined;
  const r = splitLines(resolved);
  const eq = (at: number, seg: readonly string[]) => seg.every((l, k) => r[at + k] === l);
  const first = p.clean[0]!;
  const last = p.clean[p.clean.length - 1]!;
  if (first.length + last.length > r.length || !eq(0, first) || !eq(r.length - last.length, last)) return undefined;
  const end = r.length - last.length;
  // Each run git merged on its own, placed leftmost: if the runs fit in order anywhere, they fit this way.
  const gaps: Array<[number, number]> = [];
  let pos = first.length;
  for (let i = 1; i < p.clean.length - 1; i++) {
    const seg = p.clean[i]!;
    let at = pos;
    while (at + seg.length <= end && !eq(at, seg)) at++;
    if (at + seg.length > end) return undefined;
    gaps.push([pos, at]);
    pos = at + seg.length;
  }
  gaps.push([pos, end]);
  return p.conflicts.map((c, i) => {
    const [from, to] = gaps[i]!;
    return { line: from + 1, ours: c.ours.join(''), ...(c.ancestor ? { ancestor: c.ancestor.join('') } : {}), theirs: c.theirs.join(''), result: r.slice(from, to).join('') };
  });
}
