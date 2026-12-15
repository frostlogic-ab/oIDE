## [2026-12-15] build | Usage › Flow: where a card's time went, stage by stage

Flow showed a card's lead time as one number up to Verified. With the waits recorded on 2026-12-14 (`slot_wait`,
`review_done`, `asked`) the whole lead time can be split, the way Verified to merged splits a landing.

`usage.stats` now returns, per project with merges in the range, `stages` (`FlowStages`: merged cards with a lead
time, their mean lead time, and the mean per card in each `FLOW_STAGES` stage). `stagesOf` in
`apps/desktop/src/main/services/usage-flow.ts` cuts each merged agent's approval (or start) → merge into spans: before
the start, setup, waiting for a slot, checks, review, waiting for you (`asked`, and gate ends that needed a person →
feedback or merge), landing (first Verified → merged), and what is left as working. An instant two spans share counts
once, so the stages add up to the lead time; an agent merged before the newer events has it all under working.

The Usage screen draws "Where the time went" under Flow, beside Verified to merged: one bar per project, each stage's
mean under it, categorical colours (no status colour). Local only: no telemetry event carries it.

Pages: [screen-usage](../pages/screen-usage.md).
