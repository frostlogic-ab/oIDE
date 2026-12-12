## [2026-12-12] build | The gate says checking as it takes a submit, so a restart does not lose it

Card "A restart right after a submit loses the gate: the work stays "ready for review" with no checks" (found by the gate
batches soak). `VerificationService` held a submit in memory (the turn still running, then pre-flight, the worktree
fingerprint and the checks plan) before it first published `checking`, so a quit in that moment left nothing for
`recover()`: the work stayed "ready for review" with no checks, no notice and never Verified. Now `noteSubmitted`
publishes `checking` (`checks: pending`) at once, replacing what the earlier submit left; a restart then runs the gate
again as for any `checking` gate; an agent still in the turn that submitted is resumed at start, and its gate waits
until it is idle (never "oIDE quit while it was verifying"). An answer to a check-failure send-back keeps `sent` on that
state, so a no-change answer is still known after the restart. It is cleared when the gate lets go of the submit before its pass (the turn stops,
Settings turn the gate off). The soak's restart no longer waits for that moment to pass. No new telemetry: the re-run
is already counted as `trigger: restart`. Pages: [verification](../pages/verification.md#the-bound-and-the-hand-over),
[testing](../pages/testing.md).
