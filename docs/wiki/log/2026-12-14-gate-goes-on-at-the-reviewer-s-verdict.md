## [2026-12-14] build | Gate goes on at the reviewer's verdict, before the reviewer is archived

`ReviewerService.submitVerdict` used to wait for the reviewer to end its turn (or 60 s) and for its worktree delete
before the verification gate heard the verdict. Under Max running 1 a failed verdict could then lose the reviewer's
slot to the next Autopilot card, and the builder's fix turn queued behind a whole builder turn.

Now an accepted verdict is told to the gate at once (`onEnded`), while the reviewer still holds its slot: the gate goes
on (Verified, or the send-back, which queues the builder for that slot). The reviewer is archived 2 s later
(`archiveAfterMs`) once the gate's listener promise settled, or when it ends its turn; `cleanupAfterMs` (60 s) stays as
the backstop. `whyNot` no longer counts a reviewer that gave its verdict as a running review, and `start` waits for it
to be archived, so the gate's immediate re-review (`verdictCounts`) is never "Review skipped". The gate no longer awaits
that re-review inside its listener. Fallbacks, early reviews, the nudge, `no_verdict` and Cancel are unchanged.

Tests: `reviewer.test.ts`, `verification.test.ts`, and a fake-claude case in `test/integration/reviewer.test.ts`
(`reviewer-criteria` with a new `[fake-linger:<ms>]` tag: the reviewer keeps going 30 s after its verdict). No new
telemetry. Pages: [verification](../pages/verification.md#life-of-a-review),
[agent-supervisor](../pages/agent-supervisor.md#reviewer-agents).
