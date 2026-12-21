## [2026-12-21] decision | Triage of proposed cards: brief and board rights

A second triage round kind, `proposed` (`BoardTriageScope`), for the cards waiting in the plan column before a
person approves them: `boardProposedTriageBrief` and `checkProposedTriageOps` in
`packages/protocol/src/board-triage.ts` (the approved and proposed checks now share one core), the refusal
`not_plan` (telemetry `board_triage_refused`), an amendment to ADR 0057, and
[autopilot › Triage of proposed cards](../pages/autopilot.md#triage-of-proposed-cards). Starting such a round
from main is its own card.
