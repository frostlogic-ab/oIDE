## [2026-12-07] decision | Worktree folders are deleted in a helper process

Deleting a worktree with a full `node_modules` froze artifact previews: the recursive `fs.rm` ran in
Electron's main process and filled libuv's shared thread pool, and every other file read in main
waited behind it (measured in plain Node with 45,000 files: a preview-sized read waited 4.3 to 7.6 s;
under 11 ms with the delete in a helper process). Now `WorktreeManager` takes an injected
`deleteTree`, and the app's `TreeDeleter` moves the folder into `<userData>/worktree-trash` (the path,
git prune and the branch delete are done at once), then deletes it in a `utilityProcess` running the
same `removeTree`. The cleanup queue and base checks use it too. Lock errors keep their code and still
land in `pending-cleanup.json`. A helper that exits mid-delete rejects the delete, and the folder is
queued. Trash a quit left behind is swept at the next start. [ADR 0045](../../adr/0045-worktree-folders-are-deleted-in-a-helper-process.md);
pages: [git-worktrees](../pages/git-worktrees.md#how-a-worktree-is-deleted), [architecture](../pages/architecture.md).
No telemetry: the debug log has the timings, and a delete-duration bucket would answer no product question.
