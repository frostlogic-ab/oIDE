## [2026-12-11] build | Gate batches measured: one gate_batch event per batch, Usage › Flow runs per submission

Batching is a bet that the runs spent finding a culprit cost less than one run per submission. The bet is now measured.

- Telemetry `gate_batch` is reshaped to `{ outcome, size, runs, check_ms, held_ms }`, sent exactly once per batch when it
  is over. Outcomes: `passed`, `culprit_found`, `base_failing`, `together_only`, `fell_back`, `cancelled` (`GATE_BATCH_ENDS`
  in `@oide/protocol`). A failed batch is sent once its hunt is over. Groups of a failed batch no longer send their own
  events, and `part` is gone ([telemetry](../pages/telemetry.md),
  [verification › Gate batches](../pages/verification.md#gate-batches)).
- Two new flow events, added by store migration 14 ([storage](../pages/storage.md)):
  - `gate_batch`, on the batch's first member, with `{ size, runs, outcome }`;
  - `checks_done`, when a gate's checks run answered a submission.
- Usage › Flow shows check runs per submission and the share of batches that failed, per week and per project. It also
  shows the median time from submit to checks done, next to each project's landing time
  ([screen-usage](../pages/screen-usage.md#flow)).
