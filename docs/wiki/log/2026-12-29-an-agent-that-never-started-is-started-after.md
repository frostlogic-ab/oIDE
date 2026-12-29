## [2026-12-29] build | An agent that never started is started after a restart

An agent stopped, paused or failed before its first launch was resumed after a restart or an unarchive: `--resume` on a
session the CLI never made, and its goal was not sent. `AgentSummary.started` is now `false` from the spawn, and restore and
unarchive read it (`hasStarted` in `supervisor.ts`): such an agent starts with its goal, after its setup when it has a
worktree already. A row from before the mark keeps the old rule. See [agent-supervisor](../pages/agent-supervisor.md).
