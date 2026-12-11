## [2026-12-11] build | Warm worktrees: a finished agent's worktree is reused, with its dependencies

A finished builder's worktree is no longer deleted when the project has room for it: `WorktreePool` empties it
(`WorktreeManager.recycle`) and the project's next builder starts in it on a new branch (`adopt`), so its setup updates
`node_modules` or `.venv` instead of installing from nothing. "Keep up to N ready worktrees" per project, 0 to 8, 2 by
default. The setup still always runs; the tile says "Setup: updating dependencies (reused worktree)".

- The pool takes the place of the delete, so "Clean up worktrees" still decides when a merged agent's worktree is ready
  (After 7 days keeps it for Unarchive until then).
- An agent whose worktree was handed on forgets its path (`remove` answers `'recycled'`): before, an archived agent's
  path could only name a folder that was gone; now it would name another agent's.
- Ignored files carry over, except what belongs to the agent itself (`AGENT_LOCAL_PATHS`), above all the permissions a
  person allowed it in `.claude/settings.local.json`.
- Tests of the delete itself (`archive`, `main-services` integration tests) turn the pool off for their project.

Pages: [git-worktrees](../pages/git-worktrees.md#warm-worktrees), [agent-supervisor](../pages/agent-supervisor.md),
[screen-settings](../pages/screen-settings.md), [security](../pages/security.md), [telemetry](../pages/telemetry.md).
