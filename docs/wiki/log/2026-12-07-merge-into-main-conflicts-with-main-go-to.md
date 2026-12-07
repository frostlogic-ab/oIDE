## [2026-12-07] build | Merge into main: conflicts with main go to the agent on their own

With How work lands › Merge into main and Autopilot on, a Verified card whose branch conflicted with main sat in
In review for good: the queue toasted "Ask it to resolve" and skipped it, and nothing told the agent.

- `GitService.mergeMainIntoBranch` now sets the agent's `baseConflict` (target the local base branch, main's
  HEAD, files, binary and submodules) when the merge conflicts and keep-both did not resolve it, so Ask to
  resolve › keep-current works for local landing too; a clean merge clears it
  ([git-worktrees](../pages/git-worktrees.md)).
- `LocalLandingService` has an `onConflicts(agentId)` hook, called on conflicts of main into the branch and of
  the final merge, for agents under Autopilot or with Keep branches current on. Core wires it to the gate's
  conflict round (`conflictRound` with `askToResolve(id, 'keep-current')`). Sent: the toast says the agent is
  resolving it and the queue moves on; the resolved work, Verified again, lands with no click. Not sent: the
  old Ask to resolve toast ([verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work)).
- `conflictRound` also refuses an agent over its card's budget.
- Telemetry: `local_landing` gains `gated` on conflicts ([telemetry](../pages/telemetry.md)).
