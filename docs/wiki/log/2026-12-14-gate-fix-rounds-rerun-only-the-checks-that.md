## [2026-12-14] build | Gate fix rounds rerun only the checks that failed

After a check-failure send-back, the builder's next submit no longer runs the whole checks list again: the gate runs
only the checks that failed, and the ones that passed on their first try are carried (`ChecksRunCheck.carried =
{ round, at }`). Lint and typecheck that passed a minute ago are not repeated under load to confirm a one-file fix; the
full list still runs when the work lands (local landing on the merged tree, a PR's CI).

- The whole list runs instead when the list changed, `.oide/setup`, `.oide/checks.json` or a lockfile changed since
  the failed run, a merge commit landed on the branch, its history was rewritten, the last round was not a check
  failure (a review send-back), the agent fixes main, or git cannot tell (`checks-carry.ts`, `ChecksService.carryOf`).
- A fix round runs alone, never in a gate batch (decision: simpler than a batch of failed check ids, and a batch must
  answer for the whole list). A run with carried rows is never stored in `CheckedTrees` (`wholePass` refuses it).
- Builder prompt (`checkFailureText`): oIDE reruns the failed checks after the submit, and the full list runs when the
  work lands.
- Review: a carried row reads "Passed in round N, not run again" beside its duration; its output is kept.
- Setting `agents.verification.rerunOnlyFailed` (on), Settings › Agents › "After a fix, rerun only the checks that
  failed". Telemetry: `checks_run.carried` (count bucket), the setting key in `setting_changed`.

Pages: [verification](../pages/verification.md#fix-rounds-rerun-only-the-checks-that-failed),
[autopilot](../pages/autopilot.md), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md).
