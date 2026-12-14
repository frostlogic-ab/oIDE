## [2026-12-14] build | Unarchive recreates a cleaned-up worktree from its kept branch

Clean up worktrees now deletes the folders of Done and hand-archived agents too, keeping their `oide/*` branch.
Unarchive of such an agent used to come back with Resume blocked (`WORKTREE_GONE`). Now main makes the worktree
again on the kept branch (`WorktreeManager.restore`), at the old path when it is free (the Claude Code CLI finds
the session there) and never in a folder another agent or the warm pool has. `summary.worktreeRecreated` makes
the supervisor run the project's setup before the next turn, also after a restart, and Focus shows a line until
then. A deleted branch or an untrusted project keeps the old behaviour. Telemetry: `agent_unarchived.worktree_recreated`.

Pages: [git-worktrees](../pages/git-worktrees.md), [agent-supervisor](../pages/agent-supervisor.md),
[screen-focus](../pages/screen-focus.md), [telemetry](../pages/telemetry.md).
