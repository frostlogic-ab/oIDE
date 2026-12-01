## [2026-12-01] build | Teaching tips for the verification gate

Seven one-time teaching tips (the existing `OnceTip`, no new component, store or setting) teach the
verification gate's states the first time each appears: on a Wall tile's gate badge (`wall.verifying`,
`wall.gate-fixing`, `wall.verified`, `wall.gate-failed` with the user's own Needs you key,
`wall.needs-person`), in Review on "Changed since verified" (`review.changed-since-verified`) and on
the Focus composer once a message stopped a running gate (`wall.gate-cancelled`). All hang off
`AgentSummary.verification`, so with the gate off none shows. Pages:
[design-system](../pages/design-system.md#current-tips), [verification](../pages/verification.md#ui).
Telemetry: no new event; `tip_closed` covers the new ids through `TIP_IDS`.
