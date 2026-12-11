## [2026-12-11] build | Never check the same tree twice: landing reuses a passed gate batch's answer

When a gate batch passed and main had not moved, the landing batch stacked the same members onto the same target, got
the same tree and ran the full checks a second time. The new `CheckedTrees` (`checked-trees.ts`) keeps passed
whole-list answers by project, tree, accepted list hash and a setup hash (`.oide/setup`, lockfile install on or off,
and the lockfiles in the tree). It keeps the last 50 answers for 24 h, in memory and in local state.

- Both `LandingChecksService` instances (gate batches and landing batches) record a commit they checked, but only when
  every check passed on its first try. Never a flaky pass, an `unknown` answer or a stop at the first failure.
- `LocalLandingService.startBatch` asks `passedBefore` before it runs anything. On a hit it lands at once and logs
  "Landing: this tree already passed its checks (gate batch)". The gate's own run (the single-agent landing recheck)
  looks up its worktree's tree in `ChecksService`. A main fixer never reuses an answer.
- Telemetry: `local_landing_batch` gets `reused`.

Pages: [verification](../pages/verification.md#checked-trees), [telemetry](../pages/telemetry.md).
