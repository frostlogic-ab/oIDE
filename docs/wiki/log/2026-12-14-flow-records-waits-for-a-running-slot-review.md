## [2026-12-14] build | Flow records waits for a running slot, review time and waits for a person's answer

Three waits inside a session were in no flow number, so nobody could say how much of a card's lead time they are.
Migration 16 rebuilds `flow_events` for three new kinds, each with its milliseconds in `value`:

- `slot_wait`: time `queued` for a Max running slot, written when the agent leaves the queue; a reviewer's wait goes
  on its builder (reviewers stay out of the flow).
- `review_done`: `ReviewerService.start` (the first one, across a fallback review) to the verdict, or to the review's
  end without one; written on the builder from the reviewer's `onEnded`. Cancelled reviews are not written.
- `asked`: time in `needs-permission` or `has-question` until the status moves on.

`FlowWaits` (`apps/desktop/src/main/services/flow-waits.ts`) times them in memory from `AgentsService.onSummary`: a wait
cut short by a restart, or under one second, is not written. `usage.stats` returns the count, median and total of
each, overall and per project (`slotWaitMs`, `reviewMs`, `askedMs`). Local only: no telemetry event carries them.

Pages: [screen-usage](../pages/screen-usage.md), [storage](../pages/storage.md), [telemetry](../pages/telemetry.md).
