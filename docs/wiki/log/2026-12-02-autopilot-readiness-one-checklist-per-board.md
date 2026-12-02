## [2026-12-02] build | Autopilot readiness: one checklist per board

Card "Set up Autopilot for a project: one readiness checklist". The line needs about ten switches in six
places; a person who switched Autopilot on found what was missing one empty state at a time.

- New **Autopilot readiness** panel per board (`Board/ReadinessPanel.tsx`, stations in `Board/readiness.ts`):
  Project, Board, Cards, Checks, Gate, Human paths, Landing, Merge, Limits, each with its state and one
  action. Optional stations (reviewer, Landing, Merge) read "Off: you … by hand" and count as ready.
  The header gets "Ready: 7 of 9" ([autopilot › Setup](../pages/autopilot.md#setup-readiness)).
- Opened from the header link, from the switch when a station is missing (after main's first-time dialog,
  whose text now points at "Ready"), from Columns and properties and from the board's More actions.
- Reads existing IPC only (`checks.forProject`, `settings.humanPaths`, `git.prAvailable`,
  `git.autoMergeGuard`) and adds no switch; Accept for checks goes through `checks.accept` (main confirms).
- Settings can now open on a block: route `anchor` and `projectId`, `settingsAnchorId`
  ([screen-settings](../pages/screen-settings.md)); Back returns to the board with the panel open.
- Telemetry: `autopilot_readiness_opened { from, ready }`, `autopilot_readiness_action { station }`
  ([telemetry](../pages/telemetry.md)). Docs site: agents-and-permissions guide, "Set up Autopilot".
