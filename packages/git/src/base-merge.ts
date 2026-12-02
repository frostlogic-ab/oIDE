import { createHash } from 'node:crypto';
import { isSafeRef, toGit, type Repo } from './git.js';

const SHA = /^[0-9a-f]{40,64}$/;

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
  if (!SHA.test(opts.fromTree) || !SHA.test(opts.currentTree) || !isSafeRef(opts.base)) return false;
  const git = toGit(repo);
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const line = (await git.out(['rev-list', '--parents', '-n', '1', 'HEAD'], { env })).trim().split(/\s+/);
  if (line.length !== 3 || !line.every((s) => SHA.test(s))) return false;
  const [head, ours, theirs] = line as [string, string, string];
  const treeOf = async (commit: string) => (await git.out(['rev-parse', '--verify', '--quiet', `${commit}^{tree}`], { env })).trim();
  const headTree = await treeOf(head);
  if (headTree !== opts.currentTree) return false;
  if ((await treeOf(ours)) !== opts.fromTree) return false;
  const bases = [opts.base, ...(opts.base.includes('/') ? [] : [`origin/${opts.base}`])];
  let onBase = false;
  for (const b of bases) {
    if (await git.test(['merge-base', '--is-ancestor', '--end-of-options', theirs, b], { env })) {
      onBase = true;
      break;
    }
  }
  if (!onBase) return false;
  const merged = await git.run(['merge-tree', '--write-tree', '--no-messages', '--end-of-options', ours, theirs], { env, okExitCodes: [0, 1] });
  if (merged.exitCode !== 0 || merged.stdout.split('\n')[0]!.trim() !== headTree) return false;
  const oldBase = (await git.out(['merge-base', '--end-of-options', ours, theirs], { env })).trim();
  if (!SHA.test(oldBase)) return false;
  const diff = (from: string, to: string) => git.out(['diff', '--no-ext-diff', '--no-color', '--no-renames', '--binary', '--end-of-options', from, to], { env });
  const [before, after] = await Promise.all([diff(oldBase, ours), diff(theirs, head)]);
  return branchDiffKey(before) === branchDiffKey(after);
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
 * Where the lines sit is not compared: a resolution that moves the branch's lines (its row after a
 * section main added) still counts. Looser than `onlyBaseMergedIn` (which keeps a reviewer's pass, so it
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
 * A key of a diff by what it changes: each file's header and its added and removed lines, in order.
 * Context, hunk positions and blob ids are dropped, so main moving lines around the branch's changes
 * (or a conflict resolved next to them) keeps the key.
 */
export function changedLinesKey(diff: string): string {
  const h = createHash('sha256');
  for (const l of diff.split('\n')) {
    if (l.startsWith('index ') || l.startsWith('@@') || l.startsWith(' ') || l.startsWith('\\') || l === '') continue;
    h.update(l);
    h.update('\n');
  }
  return h.digest('hex');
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
