## [2026-12-08] decision | Work that lands on its own never waits on conflicts with main

ADR 0038 amendment (2026-12-09): one rule, `landsOnItsOwn` in `GitService` (Merge into main, or Pull request with
auto-merge, and an Autopilot agent or one linked to a card on an Autopilot board). For such agents the keep-current
round probes waiting branches with Keep branches current off too, sends a conflict with main as a gated round,
keeps a refused send on "Conflicts with main" (`baseConflict.held`) and tries a reason that clears again on the next
round (at most `maxRounds` per main commit), and sends an open PR's `merge-tree` conflicts before GitHub reports them,
never twice with PR auto-fix. Review and the Wall say why a send waits; `branch_kept_current` gains
`conflicts_sent` / `conflicts_held` with a reason. Pages: [git-worktrees](../pages/git-worktrees.md),
[autopilot](../pages/autopilot.md), [verification](../pages/verification.md), [telemetry](../pages/telemetry.md).
