## [2026-12-23] build | The handover note a fresh orchestrator session starts from

oIDE can write the note a fresh orchestrator session starts from ([orchestrator](../pages/orchestrator.md#the-handover-note)):
the last lines of the thread, the active plan, the handed-off work that still runs and the person's standing wishes, at
most 6,000 characters, with no model call. Nothing sends it yet. The wishes are new: the orchestrator keeps them with
`wish_keep` ([standing wishes](../pages/orchestrator.md#standing-wishes), [mcp-server](../pages/mcp-server.md#tools)), only in
a turn the person started. New telemetry event: `orchestrator_wish` ([telemetry](../pages/telemetry.md)).
