## [2026-12-21] build | Start a proposed-cards triage from main: launch, round record, op check and IPC

Main can now start a triage round on a board's proposed cards: `artifacts.triageProposed { id, projectId? }`
(Zod-validated, the person's own: no MCP tool or extension API names it) runs
`ArtifactAgentService.triageProposed`, which takes the cards in the plan column as the round, records it as
`{ scope: 'proposed', cardIds }` next to the approved rounds (`triageRoundOf`), and starts the board's triage
agent with `boardProposedTriageBrief`, capped at Auto. `mcpArtifacts.updateBoard` checks such an agent with
`checkProposedTriageOps` under the board's lock and a plain prune; `triage_card` is hidden and refused for it;
Autopilot never sends it an approved round. Telemetry `board_triage_started` gains `scope` and `alongside`.
Pages: [autopilot › Triage of proposed cards](../pages/autopilot.md#triage-of-proposed-cards),
[telemetry](../pages/telemetry.md).
