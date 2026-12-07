# ADR 0045: Worktree folders are deleted in a helper process

- Status: accepted
- Date: 2026-12-07
- Departs from: the build brief's worktree cleanup, which deletes the folder from the main process. Uses a utility process the way the extension host does (`@oide/extension-host`).

## Context
`WorktreeManager.remove` deleted the folder with `removeTree` (`fs.rm(recursive)`) in Electron's main
process. It is asynchronous, but a worktree with a full `node_modules` (tens of thousands of files)
sends a flood of `unlink` / `rmdir` / `lstat` calls through libuv's shared thread pool (4 threads).
Every other file operation in main queued behind them, so while a worktree was deleted no artifact
preview opened. Measured in plain Node with a 45,000-file tree: a preview-sized `readFile` waited
4.3 to 7.6 s (the whole delete). `worker_threads` share the same pool, so a thread does not help.

## Decision
- `WorktreeManager` takes an injected `deleteTree` (default: `removeTree` in the same process), so
  `@oide/git` stays free of Electron.
- The app's `TreeDeleter` (`apps/desktop/src/main/reliability/tree-deleter.ts`) first renames the
  folder into `<userData>/worktree-trash/` (same volume: instant). The worktree path is free at once,
  and `git worktree prune` and the branch delete run straight away. Then it deletes the trash folder in
  a helper process. When the rename fails (another drive, a program holding the folder), it deletes
  the folder in place in the helper and waits for the result.
- The helper is one Electron `utilityProcess` (`out/main/tree-delete.js`, from
  `packages/git/src/tree-delete-worker.ts`). It starts on the first delete and stops after 60 s
  without work. It runs the same `removeTree`: `plainFs` (no asar), never following junctions, long
  paths, whole-tree retries, and the non-ASCII walk fallback.
- Errors come back with their errno `code`, so `isLockError` and `isRetryableDeleteError` work as
  before, and a held folder still lands in `pending-cleanup.json`. If the helper exits mid-delete,
  the delete rejects with code `EOIDEHELPEREXIT`, which the cleanup queue treats as worth retrying.
  A trash folder that cannot be deleted is queued. One a quit left behind is swept at the next start.
- The cleanup queue's retries and the base-check worktrees use the same deleter.

## Consequences
- With the helper, preview reads during that delete stayed under 11 ms, and removing an agent returns
  as soon as the rename is done.
- One more process while a delete runs, and a trash folder that can hold gigabytes until the helper
  finishes. A trash folder left by a quit is invisible to the person until the next start deletes it.
- Web mode and plain-Node tests have no helper and delete in-process, as before.
