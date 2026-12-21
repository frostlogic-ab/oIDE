## [2026-12-21] decision | Autopilot triages approved cards before dispatch (ADR 0057)

[ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md), amending ADR 0037 and ADR 0039:
with Autopilot on and Settings › Agents › Autopilot › Triage approved cards on (`agents.autopilot.triage`, the
default), an approved card starts only after the board's triage agent gave it a verdict, and that agent's edits of
the approved cards in its round keep the person's approval. This change lays the groundwork the triage agent,
Autopilot and the UI build on: the `triage { at, verdict?, note?, approvedVersion }` record on an approval
(`BoardApprovals.afterTriage`, `setTriage`, `triageOf`; `ArtifactStore.boardTriageOf`, `setBoardTriage`, the
`triage` option of `updateBoardFrom`), `AgentSpec.boardTriage` (main only; refused from Spawn, agents and
extensions, outside a board's artifact folder, on another CLI and in Bypass), the hold reason `triaging`, the
status counts `untriaged` and `needsPerson`, and `triage` in `artifacts.boardApprovals`. Pages:
[kanban-boards](../pages/kanban-boards.md) › Approval by a person, [security](../pages/security.md) › Autopilot,
[telemetry](../pages/telemetry.md) (`autopilot_start` reason `triaging`).
