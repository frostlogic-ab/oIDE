## [2026-12-21] decision | An orchestrator agent the person talks to (ADR 0056)

Recorded [ADR 0056](../../adr/0056-an-orchestrator-agent-the-person-talks-to.md) (decisions made with the person on
2026-12-16): one orchestrator per computer on the user's own CLI (`AgentSpec.kind: 'orchestrator'`), off the Wall and
out of Max running, parity with the person through `oide_commands` / `oide_invoke`, drive and background modes, the
accepted trust risk, Freefall-style voice approvals, local voice by default, and the one scoped exception to hard
rule 4: an opt-in cloud realtime voice model whose only tool is `orchestrator_send`. Added the contract in
`packages/protocol/src/orchestrator.ts`, the new page [orchestrator](../pages/orchestrator.md), the exception line in
CLAUDE.md and [constraints](../pages/constraints.md), and the orchestrator section of [telemetry](../pages/telemetry.md).
