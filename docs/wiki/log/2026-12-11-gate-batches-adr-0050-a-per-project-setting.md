## [2026-12-11] decision | Gate batches: ADR 0050, a per-project setting and a pure planner

ADR 0050 decides how the gate may check several submissions together on one stacked tree: for each member, "checks
passed" means they passed on a tree with its pinned commit, main and the other members; failures reach a builder only
once pinned on that member alone; fixers of main, person-gated or package.json-flagged diffs and conflicting members
are never batched; landing still checks the final tree. Batch sizes come from a cost model (expected runs per member)
over the per-member failure rate. Added `agents.verification.gateBatch` with `gateBatchOf` / `gateBatchCap`, and the
pure planner `planGateBatch` (`gate-batch-plan.ts`); nothing runs batches yet. Pages:
[verification](../pages/verification.md#gate-batches-decided-not-yet-wired-in).
