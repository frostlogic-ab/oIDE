## [2026-12-07] build | Conflicting PR with auto-merge never stays stuck

With Pull request landing, auto-merge and Autopilot on, a card whose PR conflicted could sit forever: the
"Resolving merge conflicts" mark (`mergeConflict`) was cleared only on `submit_for_review`, so a turn that
ended without one held PR auto-fix, keep-current and the gate's `conflictRound` back for good, and the
other guards (budget, gate, Resume blocked, status) skipped without a trace.

- `GitService.noteSummary` drops the mark when the turn that had it ends without a submit, as an
  unsubmitted `prFix` is; `dropStaleConflict` (in `autoFixPr` and the keep-current round) drops one no
  turn was seen for when the conflicts are gone or it is older than 6 hours. Never while the agent works.
- A conflicting PR on an Autopilot agent whose conflicts cannot be sent is said once per PR head and
  reason (warning, debug line, `pr_autofix` `held` with `reason`), and Review shows the same sentence
  next to the auto-merge line (`prFixHeld`, `prFixHeldLine`).

Pages: [git-worktrees](../pages/git-worktrees.md#pr-auto-fix), [verification](../pages/verification.md),
[telemetry](../pages/telemetry.md).
