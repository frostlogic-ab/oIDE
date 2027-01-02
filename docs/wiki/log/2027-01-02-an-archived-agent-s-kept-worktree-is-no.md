## [2027-01-02] build | An archived agent's kept worktree is no longer watched

An agent archived with its worktree kept left that folder watched until oIDE restarted. `AgentsService` now lets it go on the
archive (`letGoOfWorktree`), unless another agent on the Wall works in the same folder; a project's own folder is never let go
this way. The worktree stays a root, so its files still open, and Unarchive watches it again.

The archive does not wait for the watcher to close: a frozen one can take 20 s. `GitService.unwatch` therefore remembers a watcher
that is still closing, and a second call (the delete of the folder by Clean up worktrees "Right away") and `dispose` wait for it.

Tests: `test/integration/worktree-watch.test.ts` and `git.test.ts`. Page: [git-worktrees](../pages/git-worktrees.md).
