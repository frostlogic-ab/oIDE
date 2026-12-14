## [2026-12-14] build | Clean up worktrees applies to every archived agent

Settings › Agents › Clean up worktrees only ever deleted merged agents' worktrees: agents that ended Done (auto-archived
as `completed`) or were archived by hand kept their folder, `node_modules` and all, until someone deleted it in
Settings › Projects. Now every archived agent with a worktree of its own is covered: merged, a merged PR, done and
archived by hand (Discard keeps its dialog's choice). One key per agent, `wtcleanup:<agentId>` → `{ at, reason }`,
replaces `merged:<agentId>` (old keys are still honoured, as `merged`); `sweepMerged` is now `sweepArchived`. Right
away deletes in the background after the archive; After 7 days waits for the startup sweep.

Nothing is lost: a worktree with uncommitted or untracked files, a locked one, or one another agent works in is kept;
the branch is deleted only when its commits are all in main (`removeWorktreeOf` gained `deleteBranch`), otherwise it
stays with its commits. A merged PR's worktree is no longer deleted inside the archive call either. New telemetry event
`worktree_cleanup` (`reason`, `when`, `outcome`). The Settings description now says which agents it covers.

Pages: [git-worktrees](../pages/git-worktrees.md#clean-up-worktrees-every-archived-agent),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
