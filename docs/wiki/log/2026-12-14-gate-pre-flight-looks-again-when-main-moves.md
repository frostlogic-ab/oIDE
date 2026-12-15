## [2026-12-14] build | Gate: pre-flight looks again when main moves

The gate's conflict pre-flight looked once, at the start of a pass. With many runs in the checks queue, main moves while
a pass waits or runs; a branch that started to conflict paid for its whole run, ended Verified, conflicted at landing and
ran the whole list again. Now, for work that lands on its own, the pre-flight looks again after main moves (debounced,
one agent after another) and just before a queued run takes a slot. Conflicts the agent must resolve stop the pass: its
checks run is cancelled (a batch goes on without it), the reviewer stops, and the conflicts go to the agent as this gate's
round. Conflicts that keeping both sides resolves are left for landing (`keepBothWouldResolve`, read-only).
`gate_preflight` gets `when` and `stopped`. Pages: [verification](../pages/verification.md) (Pre-flight),
[telemetry](../pages/telemetry.md).
