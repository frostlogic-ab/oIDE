## [2026-12-12] review | A new checks run while a cancelled one winds down: one waiter, the gate first

Review of the minimal fix the gate batches soak carried (`ChecksService.run` waits for a cancelled run still winding
down, so a quick resubmit after a person's message is checked, not `checks-missing`). Three gaps closed in
`apps/desktop/src/main/services/checks.ts`:

- Two calls in the same window (the gate's submit and a person's Run checks) both waited and raced; the loser was
  refused, and when that was the gate the work still ended `checks-missing`. Now one call waits per agent; another is
  refused, except the gate's, which takes the place of a waiting manual call or plain run on submit.
- The plain run on submit (no gate) skipped an agent whose only run was a cancelled one still ending: that submission
  was never checked. It now calls `run`, which waits.
- The wait loops until no cancelled run is left, not only the first one.

See [verification](../pages/verification.md#the-runner-checksservice-appsdesktopsrcmainserviceschecksts).
Tests: `checks.test.ts` › "a new run while a cancelled one still winds down" (three of its four fail on the old code).
