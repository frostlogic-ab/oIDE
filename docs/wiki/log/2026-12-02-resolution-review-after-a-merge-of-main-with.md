## [2026-12-02] build | Resolution review after a merge of main with resolved conflicts

Any conflict in a merge of main, even one wiki table row where both sides were kept, used to send the whole
branch to a new reviewer: one card had 8 gate passes for one feature, 4 of them main merges with a full review
each. Now, when the builder's last verdict passed at the merge's first parent and the merge commit differs from
`git merge-tree --write-tree`'s result only inside the conflicted hunks (`resolvedBaseMerge`, new in
`@oide/git`), the gate's reviewer gets a resolution review: each hunk's branch side, common ancestor, main's
side and result, with the brief "Check that the resolution keeps both sides' intent; the feature was reviewed
before". Checks run in full. The verdict carries `resolution { files, featureReviewedAt }` and reads
"Resolution reviewed (2 files); feature reviewed at 1a2b3c4". Any other change gets a full review.
Telemetry: `review_agent_run` gains `scope: full | resolution`. ADR 0036 amended.

Pages: [verification](../pages/verification.md), [telemetry](../pages/telemetry.md).
