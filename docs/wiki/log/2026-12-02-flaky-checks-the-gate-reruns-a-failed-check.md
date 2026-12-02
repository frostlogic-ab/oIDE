## [2026-12-02] build | Flaky checks: the gate reruns a failed check once

One timeout under load used to cost the verification gate a whole fix round (a `check-failure` turn
that learns "not caused by this branch") and could end the work as "Gate failed". Now a checks run the
gate starts runs the checks that failed or timed out once more, right away and in the same slot, when
the worktree fingerprint did not change during the run. A check that passes then ends `flaky` (new
`ChecksRunCheck` status, with `firstTry`), counts as passed, and nothing goes to the builder; one that
fails again is sent back as before. A pass on the rerun does not count when the worktree changed during
the rerun. Manual Run checks never reruns.

- Setting `agents.verification.rerunFailedChecks` (on), Settings › Agents › Verify work before review.
- Review › Checks oIDE ran: amber check, "Flaky" chip, "Failed, then passed on a rerun", both outputs
  (`checks.output` returns `first`). Wall tile: "oIDE checks: 3 of 3 passed · 1 flaky".
- Usage › Flow: flaky checks per week and per project (flow event `checks_flaky`, store migration 8
  rebuilds `flow_events` for its CHECK constraint).
- Telemetry: `checks_run.flaky` (count bucket); `agents.verification.rerunFailedChecks` in `setting_changed`.

Pages: [verification](../pages/verification.md#flaky-checks-one-rerun-before-a-send-back),
[screen-review](../pages/screen-review.md#checks-oide-ran), [screen-usage](../pages/screen-usage.md#flow),
[screen-settings](../pages/screen-settings.md), [storage](../pages/storage.md),
[telemetry](../pages/telemetry.md).
