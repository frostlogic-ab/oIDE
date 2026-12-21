## [2026-12-21] decision | Research mode for artifact agents

[ADR 0056](../../adr/0056-research-records-made-by-a-research-agent.md): a research agent (`AgentSpec.purpose:
'research'`, Claude Code only, never Bypass, no Max running slot, one of its record's conversations) studies a question
in the project (read-only), on the web and through subagents, and keeps what it finds in a research record: a doc
artifact marked `ArtifactMeta.research` with `doc.md` (the report) and `sources.md` (numbered sources). It writes only
its record; cards, a design or a doc come from it only when the person asks (hand-over). The contract is in
`packages/protocol/src/research.ts` and `artifacts.startResearch`; telemetry `research_started` and `research_handoff`.
Pages: new [research](../pages/research.md); [protocol](../pages/protocol.md), [telemetry](../pages/telemetry.md),
[index](../index.md).
