## [2026-12-11] build | The reviewer may start while the checks wait

Card "Gate batches: let the reviewer start while the checks wait in a batch (opt-in)"
([ADR 0036](../../adr/0036-verification-gate.md), amendment 2026-12-11). Setting
`agents.verification.reviewWhileChecking` (Settings › Agents › "Review while the checks wait", off by default): when a
submission's check run waits in the queue or runs in a gate batch, `VerificationService` starts the reviewer at once and
keeps both results. Failed checks cancel it and only they go back; a verdict counts only for the content the checks
passed on (`GitService.reviewedTree` against `checksRun.fingerprint`). The reviewer's first message says the checks are
still running. Telemetry: `review_agent_run.parallel`. Pages: [verification](../pages/verification.md#flow),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
