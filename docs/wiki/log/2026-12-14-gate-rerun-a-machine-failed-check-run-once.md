## [2026-12-14] build | Gate: rerun a machine-failed check run once the machine is quiet

A gate run that failed because of the machine (`environment`, a cancelled run, a part of a failed gate
batch that gave no answer) used to wait the full 2, 5 or 15 min before it ran again, even when the load
was gone seconds later. `VerificationService.retryLater` now also looks at the CPU (the sampler
ChecksService reads, passed in as `machine` from `core.ts`) every `MACHINE_POLL_MS` and runs the retry once
the load has stayed under `CPU_THRESHOLD` for `QUIET_RETRY_MS` (30 s) in a row, so never sooner than 30 s
after the failure. On a busy machine nothing changes: the same delays, 3 retries, then the hand-over.
`retry.at` stays the latest time; the reason and the gate's steps say "when the machine is quiet, within
2 min". `clearRetry` stops the look at the CPU with the timer. No new telemetry (`checks_run.waited_ms`).

Pages: [verification](../pages/verification.md) › Retry later, never a round.
