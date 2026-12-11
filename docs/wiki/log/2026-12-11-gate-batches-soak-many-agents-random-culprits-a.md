## [2026-12-11] build | Gate batches soak: many agents, random culprits, a restart, invariants

`test/gates/gate-batch-soak.test.ts` (world in `gate-batch-world.ts`) guards gate batches the way the M2 soak guards the
line: a seeded scenario of 10 to 20 agents on the real gate, checks and batch services in real repositories, with culprits,
pairs that fail only together, messages, stops and edits in the middle of batches, main moving once and one restart. Nine
invariants hold after every event and at the end; a broken one names itself, the seed and the replay command. Four
sabotage tests prove the soak notices. It is left out of `pnpm test` (`vitest.config.ts`) and runs as its own step in
CI's unit test job on all three systems: 59-70 s pinned to 4 CPUs on Windows, 18-20 s in a 4-CPU Linux container,
within a 110 s budget per test. See
[testing](../pages/testing.md#gate-batches-soak).

- **Fixed on the way**: a batch member a person messaged that submitted again before its batch had stopped ended
  `checks-missing` ("Checks are already running"). `ChecksService.run` now waits for a cancelled run that is still
  winding down ([verification](../pages/verification.md#gate-batches)); regression test in `gate-batch.test.ts`, and the
  soak's quick answers reach that window (seed 48 fails without the fix).
- **Filed as cards**: the planner counts a culprit twice in its failure rate, so one failure in a young project turns
  batching off; a restart in the moment between a submit and its gate's first state loses that gate.
