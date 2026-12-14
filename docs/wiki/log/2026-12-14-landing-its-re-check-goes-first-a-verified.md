## [2026-12-14] build | Landing: its re-check goes first, a Verified fixer passes it, the wait shows

On 2026-12-14 local landing merged nothing for 1 h 45 min: it waited on one agent's re-check with main merged in, which
queued for the CPU behind about 12 gate runs of new work, while the Fix main fixer and 4 more Verified cards waited and
nothing said why.

- `ChecksService.goesFirst` (core: `LocalLandingService.rechecking` or `MainFixService.isFixer`): such a run goes to the
  front of the checks queue, whole list, never batched; it still waits for a slot and the CPU, and nothing else starts
  while it does.
- `LocalLandingService.passFixer`: while the queue waits on another agent's re-check, a Verified fixer of a failing main
  lands at once (`fixer_passed`); the stale re-check's agent is merged with the new target and checked again.
- The wait shows: `current.since` in the landing status, "Landing: checking <card> with main merged in (since 22:00)" in
  the status bar, one main.log line when it starts and one when it ends, one warning after 10 min with work waiting.

Pages: [verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work),
[autopilot](../pages/autopilot.md#fix-main-on-its-own), [telemetry](../pages/telemetry.md).
