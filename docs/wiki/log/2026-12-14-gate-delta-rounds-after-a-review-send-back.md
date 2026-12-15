## [2026-12-14] build | Gate: delta rounds after a review send-back or a conflict round

A resubmit after a review send-back or a conflict round ran the whole checks list again (about 7 minutes of Test),
though the checks had passed on the work just before; such submits failed a check only 3-4% of the time, mostly noise.
Now it checks only what the change since that pass affects ([verification › Delta rounds](../pages/verification.md#delta-rounds-after-a-review-send-back-or-a-conflict-round)):
prose only runs the checks that read prose (Wiki lint) and carries the others ("Passed on 1a2b3c4, not affected by this
change"); code runs every check, a slow one with the new `relatedFiles` (`.oide/checks.json`, shared with the landing
recheck) on the changed files only; a lockfile, `.oide/setup`, the checks list or a config file runs the whole list.
For a conflict round the delta is the merge's both-sides files plus what the agent changed after. Never for a main
fixer or a first submit. Settings' "After a fix, rerun only the checks that failed" covers it; telemetry
`checks_run.delta` and `related_files` ([telemetry](../pages/telemetry.md), [screen-settings](../pages/screen-settings.md)).
