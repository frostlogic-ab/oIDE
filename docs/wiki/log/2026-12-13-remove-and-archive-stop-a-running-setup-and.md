## [2026-12-13] build | Remove and Archive stop a running setup and wait for a starting CLI before deleting the worktree

Follow-up to "Remove cancels a launch in progress before it deletes the worktree": two more paths could
leave a process working in a worktree being deleted, which Windows cannot delete. A long `.oide/setup`
(or lockfile install) kept running after Remove or Archive, since bumping the launch token only stops the
launch at its next step; and a CLI whose `driver.start` had spawned but not returned was not yet the
agent's handle, so `killProcess` missed it. Remove and Archive now abort the launch's setup through
`WorktreeProvider.runSetup`'s new `signal` (the agents service passes it to `runShellCommand`, which ends
the process tree) and, when they delete the worktree, wait (up to 15 s) for the launch to unwind first.
An aborted setup is not timed, not retried in a fresh worktree and its worktree is not kept warm. See
[agent-supervisor](../pages/agent-supervisor.md).
