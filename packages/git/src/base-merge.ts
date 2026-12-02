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
