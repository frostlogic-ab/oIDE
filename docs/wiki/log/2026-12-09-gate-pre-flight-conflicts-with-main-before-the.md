## [2026-12-09] build | Gate pre-flight: conflicts with main before the checks

For work that lands on its own, the verification gate now looks at what the branch lands on before its checks
run ([verification](../pages/verification.md#pre-flight-conflicts-with-main-before-the-checks)). A branch that
would conflict with main goes back to its agent as the gate's round (`fixing: conflicts`, counted against
`maxRounds`), with no check command and no reviewer turn spent on code that must change anyway. Conflicts where
both sides only added lines are kept both first, then the checks run. Behind but clean runs the checks as
before; a pre-flight git cannot answer never fails the gate. New: `GitService.baseConflictPreflight` (read-only,
`git merge-tree`) and `GitService.preflightConflicts`; card comment "Conflicts with main before checks: sent to
the agent"; telemetry `gate_preflight` ([telemetry](../pages/telemetry.md)).
