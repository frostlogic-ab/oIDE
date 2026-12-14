## [2026-12-14] decision | Gate: a review after a send-back starts from the earlier findings

Every gate round got a new reviewer with the same first message, so the reviewer after a fix judged the whole branch
from nothing: a full review to confirm a small fix, and a chance to fail it on a point the first reviewer let pass.
ADR 0034 amendment (2026-12-14): a reviewer may be shown the earlier review of the same work.

- Every verdict records the commit it judged (`ReviewVerdict.commit`).
- The gate passes `followUp` to `ReviewerService.start` once it has sent a failed review back (kept across a restart
  while `fixing: review`). When the last verdict came from the gate, failed, and its commit is still an ancestor of the
  branch (`diffSince` in `@oide/git`), the first message adds the earlier review (summary, findings with severity, file
  and line, unmet criteria with notes) and the diff since that commit, each a `<data>` block, and the brief "first
  check that each earlier finding is resolved, then read what changed since for new problems". A diff over 60 000
  characters is left out and the message says so. `review_diff` and `normalizeVerdict` are unchanged.
- Full reviews as before, word for word: a first review, Request a review, a resolution review, an earlier commit git
  cannot find on the branch.
- `ReviewVerdict.followUp = { of, findings }`; Review and the tile tooltip say "Follow-up review: 3 earlier findings
  checked". Telemetry: `review_agent_run.scope` gains `follow_up`.
- Tests: `reviewer.test.ts` (the message, the cap, the cases that stay full), `diff-since.test.ts`, one gate round with
  fake-claude's new `reviewer-two-findings` scenario in `test/integration/verification-gate.test.ts`.

Pages: [verification](../pages/verification.md#starting-a-review), [telemetry](../pages/telemetry.md).
