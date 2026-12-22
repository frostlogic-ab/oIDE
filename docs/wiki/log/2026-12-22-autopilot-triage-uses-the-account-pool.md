## [2026-12-22] build | Autopilot triage uses the account pool

A new triage conversation for approved cards starts on the account the pool's pick chooses, through the same function
as a builder's start (`AutopilotService.chooseMember`): Claude Code members only, no running slot needed, and round
robin's cursor stays where it was. Before, triage checked only the project's default account, so cards without a
verdict waited while another account was free. A live conversation is checked on the account it runs on; when an
account line holds it, a new one starts on a free member, also when the old one hit the rate limit during its turn
(main then empties the old one's round). `TriageBoardInput` gets `accountId`, and
`autopilot_triage` with `started` gets `pick` and `pool`.
[ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md) amendment. Pages:
[autopilot › How Autopilot drives triage](../pages/autopilot.md#how-autopilot-drives-triage),
[telemetry](../pages/telemetry.md).
