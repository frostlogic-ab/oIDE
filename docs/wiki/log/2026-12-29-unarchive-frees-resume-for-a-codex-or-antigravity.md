## [2026-12-29] build | Unarchive frees Resume for a Codex or Antigravity agent that never started

These agents have no `sessionId` until their CLI reports one, so an unarchive blocked Resume for one that never ran ("This
agent never started a session, so there is nothing to resume."), though the supervisor could start it with its goal.
`AgentsService.unarchive` now reads `summary.started` too: `false` leaves Resume free, unset (a row from before the mark)
stays blocked, and a worktree that is gone for good still blocks it. Focus's line on an archived agent
(`archivedResumeNote`) follows the same rule. See [agent-supervisor](../pages/agent-supervisor.md) and
[screen-focus](../pages/screen-focus.md).
