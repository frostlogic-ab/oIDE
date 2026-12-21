## [2026-12-21] build | research_handoff: the research agent hands over behind oIDE's prompt

A research agent asked for cards, a design or a doc now calls `research_handoff`: main checks (board order: `boardId`,
the record's `research.from` board, the project's most recently changed board), oIDE asks the person with its own
prompt (no Always), then `ResearchService.handoff` starts the board's planning agent or a new design or doc and its
agent, with the record as context. The research agent still writes only its record. Pages:
[research](../pages/research.md) (Hand-over by the agent), [mcp-server](../pages/mcp-server.md). Telemetry:
`research_handoff` with `via: 'agent'` (already in the catalogue).
