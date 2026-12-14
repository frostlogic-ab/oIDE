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
  return (await cleanBaseMerge(toGit(repo), opts)) !== undefined;
}

/** `onlyBaseMergedIn`'s merge: HEAD, its parents (the work as it was, the base merged in) and the old merge base. */
async function cleanBaseMerge(git: Git, opts: { fromTree: string; currentTree: string; base: string }): Promise<{ head: string; ours: string; theirs: string; oldBase: string } | undefined> {
  if (!SHA.test(opts.fromTree) || !SHA.test(opts.currentTree)) return undefined;
  const m = await baseMerge(git, { reviewed: opts.fromTree, base: opts.base });
  if (!m || m.headTree !== opts.currentTree) return undefined;
  const merged = await git.run(['merge-tree', '--write-tree', '--no-messages', '--end-of-options', m.ours, m.theirs], { env: ENV, okExitCodes: [0, 1] });
  if (merged.exitCode !== 0 || merged.stdout.split('\n')[0]!.trim() !== m.headTree) return undefined;
  const oldBase = (await git.out(['merge-base', '--end-of-options', m.ours, m.theirs], { env: ENV })).trim();
  if (!SHA.test(oldBase)) return undefined;
  const diff = (from: string, to: string) => git.out(['diff', '--no-ext-diff', '--no-color', '--no-renames', '--binary', '--end-of-options', from, to], { env: ENV });
  const [before, after] = await Promise.all([diff(oldBase, m.ours), diff(m.theirs, m.head)]);
  return branchDiffKey(before) === branchDiffKey(after) ? { head: m.head, ours: m.ours, theirs: m.theirs, oldBase } : undefined;
}

/** What each side of a clean merge of the base changed (`baseMergedInFiles`), repository-relative paths. */
export interface BaseMergedInFiles {
  /** The branch's own changes against the merge base. */
  branch: string[];
  /** What the base changed between the merge base the work was on and the commit merged in. */
  base: string[];
}

/**
 * When `onlyBaseMergedIn` holds: the files the branch changed against the merge base, and the files the base changed
 * since the merge base the work was on (wiki verification.md › Local landing: a recheck runs only the tests related to
 * them). Deleted files included. Undefined whenever `onlyBaseMergedIn` is false or git cannot say.
 */
export async function baseMergedInFiles(repo: Repo, opts: { fromTree: string; currentTree: string; base: string }): Promise<BaseMergedInFiles | undefined> {
  const git = toGit(repo);
  const m = await cleanBaseMerge(git, opts);
  if (!m) return undefined;
  const names = async (from: string, to: string) => (await git.out(['diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', '--end-of-options', from, to], { env: ENV })).split('\0').filter(Boolean);
  const [branch, base] = await Promise.all([names(m.oldBase, m.ours), names(m.oldBase, m.theirs)]);
  return { branch, base };
}

/** What `mergedInOnly` found: main merged in, conflicts resolved, the branch's own changes untouched. */
export interface BaseMergedIn {
  /** The latest merge commit (full id). */
  commit: string;
  /** Merges of the base since the work as it was (1 or more). */
  merges: number;
  /** Files whose conflicts were resolved in those merges (repository-relative, at most 50); empty: clean. */
  conflicts: string[];
}

/** First-parent commits looked at, back from HEAD, for the work as it was. */
const MERGED_IN_DEPTH = 20;

/**
 * Whether the only change to a checkout since `fromTree` is main merged in, conflicts resolved or not,
 * with the branch's own changes the same (card comments, kanban-boards.md): walking HEAD's first parents
 * back to a commit whose tree is `fromTree`, every commit on the way is a merge whose second parent is
 * on `base` (or `origin/<base>`); nothing is uncommitted (`currentTree` is HEAD's tree); and the lines
 * the branch adds and removes against the base are the same before and after (`changedLinesKey`: files
 * and changed lines, context and positions aside). A conflict resolved by keeping both sides keeps them
 * the same; one that rewrote the branch's lines, or any edit made in a merge, does not.
 *
 * Where the lines sit in a function or a document is not compared: a resolution that moves the branch's
 * lines (its row after a section main added) still counts; one that moves them into another function
 * (git's hunk funcname context) does not. Looser than `onlyBaseMergedIn` (which keeps a reviewer's pass, so it
 * allows no conflict and no moved context): this one only decides how much a card says about a
 * re-verify; the checks and the reviewer run either way. Undefined when it is not
 * merge-only or git cannot tell.
 */
export async function mergedInOnly(repo: Repo, opts: { fromTree: string; currentTree: string; base: string }): Promise<BaseMergedIn | undefined> {
  if (!SHA.test(opts.fromTree) || !SHA.test(opts.currentTree) || opts.fromTree === opts.currentTree || !isSafeRef(opts.base)) return undefined;
  const git = toGit(repo);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  // "<commit> <tree> <parents...>" per first-parent commit, newest first.
  const log = (await git.out(['log', '--first-parent', `-n${MERGED_IN_DEPTH + 1}`, '--format=%H %T %P', 'HEAD'], { env })).trim().split('\n');
  const rows = log.map((l) => l.trim().split(/\s+/)).filter((r) => r.length >= 2 && r.every((s) => SHA.test(s)));
  if (!rows.length || rows[0]![1] !== opts.currentTree) return undefined;
  const merges: Array<{ commit: string; ours: string; theirs: string }> = [];
  let from: string | undefined;
  for (const [commit, tree, ...parents] of rows) {
    if (tree === opts.fromTree) {
      from = commit;
      break;
    }
    if (parents.length !== 2) return undefined;
    merges.push({ commit: commit!, ours: parents[0]!, theirs: parents[1]! });
  }
  if (!from || !merges.length) return undefined;
  const bases = [opts.base, ...(opts.base.includes('/') ? [] : [`origin/${opts.base}`])];
  for (const m of merges) {
    let onBase = false;
    for (const b of bases) {
      if (await git.test(['merge-base', '--is-ancestor', '--end-of-options', m.theirs, b], { env })) {
        onBase = true;
        break;
      }
    }
    if (!onBase) return undefined;
  }
  const latest = merges[0]!;
  const oldBase = (await git.out(['merge-base', '--end-of-options', from, latest.theirs], { env })).trim();
  if (!SHA.test(oldBase)) return undefined;
  const diff = (a: string, b: string) => git.out(['diff', '--no-ext-diff', '--no-color', '--no-renames', '--binary', '-U0', '--end-of-options', a, b], { env });
  const [before, after] = await Promise.all([diff(oldBase, from), diff(latest.theirs, latest.commit)]);
  if (changedLinesKey(before) !== changedLinesKey(after)) return undefined;
  const conflicts = new Set<string>();
  for (const m of merges) {
    // Exit 1: conflicts, listed after the tree id. Older git (no --write-tree): the count is unknown, left out.
    const r = await git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', '--end-of-options', m.ours, m.theirs], { env, okExitCodes: [0, 1, 128, 129] }).catch(() => undefined);
    if (r?.exitCode !== 1) continue;
    for (const p of r.stdout.split('\0').slice(1)) {
      if (!p) break;
      conflicts.add(p);
    }
  }
  return { commit: latest.commit, merges: merges.length, conflicts: [...conflicts].slice(0, 50) };
}

/**
 * A key of a diff by what it changes: each file's header, the function each hunk sits in (the text git
 * writes after a hunk header's `@@`, its funcname context), and the added and removed lines, in order.
 * Context lines, hunk positions and blob ids are dropped, so main moving lines around the branch's
 * changes (or a conflict resolved next to them) keeps the key; a branch line moved into another function
 * does not.
 */
export function changedLinesKey(diff: string): string {
  const h = createHash('sha256');
  for (const l of diff.split('\n')) {
    if (l.startsWith('index ') || l.startsWith(' ') || l.startsWith('\\') || l === '') continue;
    // "@@ -1,3 +1,3 @@ function a() {": only the function it sits in counts, not where.
    h.update(l.startsWith('@@') ? `@@${l.replace(/^@@ [^@]* @@ ?/, '')}` : l);
    h.update('\n');
  }
  return h.digest('hex');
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
