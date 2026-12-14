## [2026-12-14] build | Unarchive recreates a cleaned-up worktree from its kept branch

Clean up worktrees now deletes the folders of Done and hand-archived agents too, keeping their `oide/*` branch.
Unarchive of such an agent used to come back with Resume blocked (`WORKTREE_GONE`). Now main makes the worktree
again on the kept branch (`WorktreeManager.restore`), at its old path only: the Claude Code CLI keeps sessions per
working directory, so `--resume` finds the session there and nowhere else. When that folder is someone else's now
(another agent's, the warm pool's), nothing is made and Resume stays blocked with a reason that says the branch is
kept. Delete permanently waits for an Unarchive that is making the worktree. `summary.worktreeRecreated` makes
the supervisor run the project's setup before the next turn, also after a restart, and Focus shows a line until
then. A deleted branch or an untrusted project keeps the old behaviour. Telemetry: `agent_unarchived.worktree_recreated`.

Pages: [git-worktrees](../pages/git-worktrees.md), [agent-supervisor](../pages/agent-supervisor.md),
[screen-focus](../pages/screen-focus.md), [telemetry](../pages/telemetry.md).
