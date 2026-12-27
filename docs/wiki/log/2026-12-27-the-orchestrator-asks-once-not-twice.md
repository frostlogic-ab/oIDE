## [2026-12-27] decision | The orchestrator asks once, not twice

Accepting checks, the first "Merge into main" and other steps with their own native dialog showed a countdown first, then the
dialog. Now main skips the countdown when that dialog is certain to open and tells the whole change; in any doubt the
countdown stays, so nothing runs unasked. The panel says "Waiting for your answer in the dialog", and a no there reaches the
orchestrator as refused. A call whose countdown was skipped asks or is refused even when another call answered its question
first (`confirmOwed`): two first schedules at once ask twice, once each.

- [Orchestrator › One question, not two](../pages/orchestrator.md#one-question-not-two): the rule, `OWN_DIALOGS` and its tests.
- [ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md), amendment "one question, not two".
- [Telemetry](../pages/telemetry.md): `orchestrator_confirmation` has `via` (countdown or dialog).
