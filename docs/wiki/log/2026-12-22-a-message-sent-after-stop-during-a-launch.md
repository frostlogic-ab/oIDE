## [2026-12-22] build | A message sent after Stop, during a launch, starts the agent again

A message to a stopped agent starts it again, but one sent while the stopped launch was still unwinding (its worktree or
`.oide/setup` not done) stayed held, with the agent Stopped, until the next message or a Resume. The end of
`Supervisor.launch()` now calls `enqueueResume` when the agent is `stopped` with messages held: Stop empties them, so
they were sent after it. This is checked before a waiting `restartWhenIdle`, which does nothing without a live process;
the new launch takes its mode. A launch that failed, a second Stop, archive, remove and quit start nothing.

Pages: [agent-supervisor](../pages/agent-supervisor.md) (Lifecycle and queue).
