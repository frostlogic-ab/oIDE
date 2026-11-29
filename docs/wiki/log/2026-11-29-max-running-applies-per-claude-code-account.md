## [2026-11-29] decision | Max running applies per Claude Code account

Checked how Settings › Agents › Max running was counted: one global cap across every account, as ADR
0021 had decided. Each account is its own plan, so the cap now applies per account
([ADR 0024](../../adr/0024-max-running-per-account.md)): two accounts with Max running 3 run up to 6
agents, 3 on each. `Supervisor.pump()` skips queued agents whose account is full instead of stopping
at them, and `wake()` only waits behind agents queued on the same account. Settings and the queued
tile say "per Claude Code account". Pages: [agent-supervisor](../pages/agent-supervisor.md),
[claude-accounts](../pages/claude-accounts.md).
