## [2026-12-21] build | Triage agent's board rights and triage_card

Autopilot triage (ADR 0057): main now knows which board writes are the triage agent's and keeps the approval
for those. `checkTriageOps` (`packages/protocol/src/board-triage.ts`) allows only `update_card` (title, body,
existing-option props, blockers) and `add_comment` on the cards of its round still in the queue, and refuses the
rest with a reason (`BoardTriageError`, telemetry `board_triage_refused`). `mcpArtifacts.updateBoard` runs it
under the board's lock and hands the round to `updateBoardFrom`, so `afterTriage` keeps the approval with the new
hash; the round is `ArtifactAgentService`'s own record (`triageRoundOf`). The new MCP tool `triage_card`, offered
only to a triage agent, records `ready` or `needs_person` (with an oIDE comment carrying the note, at most 500
characters, plain text) for a card of its round that is still approved.

Pages: [autopilot](../pages/autopilot.md) (Triage before dispatch: its round, what it may change, what keeps the
approval, the verdict), [security](../pages/security.md) (Autopilot), [telemetry](../pages/telemetry.md).
