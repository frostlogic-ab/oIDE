## [2026-12-02] decision | A PR conflict fix is pushed once its checks pass, not after the reviewer

Reported: with Autopilot on, an agent fixing its PR's conflicts "does not push, and the job gets stuck".
The local event history showed the push did come, but only after the whole verification gate, and the
gate's reviewer sat in the Max running queue behind Autopilot's own agents (PR #161: submitted 16:04,
reviewer queued 16:09 to 16:30, pushed 16:31). Meanwhile the PR kept conflicting, auto-merge stayed off,
and main moved on, so PRs conflicted again before the fix landed.

Decision ([ADR 0036](../../adr/0036-verification-gate.md), amendment of 2026-12-02):
`VerificationService.prPush(agentId, 'conflicts')` answers `push` once the gate's checks passed (or the
project declares none) and only the reviewer is left. CI fixes and every other caller keep the strict
answer. The reviewer still runs and Verified (auto-merge, landing) still waits for it. A fix pushed before
Verified is first asked `landing.needsPerson` (ADR 0035) and handed over with a warning if it touches
paths that always need a person. `pr_autofix` gains `verified` on `pushed`.

Pages: [verification](../pages/verification.md#pr-auto-fix-interplay),
[screen-wall](../pages/screen-wall.md#verification-gate), [telemetry](../pages/telemetry.md).
