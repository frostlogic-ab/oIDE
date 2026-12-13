## [2026-12-13] build | Remove cancels a launch in progress before it deletes the worktree

CI on main failed on Windows in `test/integration/warm-worktrees.test.ts`: an agent removed with its
worktree while `.oide/setup` ran kept its folder. `Supervisor.remove` left the launch running while it
deleted the worktree (the agent stays registered until the delete returns), so the setup's end started
the CLI in the folder being deleted; Windows could not delete a folder a process ran in, and the delete
went to the background cleanup queue. Remove now bumps the launch token first, as Stop does, so the
launch stops at its next step. See [agent-supervisor](../pages/agent-supervisor.md).
