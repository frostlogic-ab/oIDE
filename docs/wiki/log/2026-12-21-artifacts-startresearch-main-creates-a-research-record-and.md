## [2026-12-21] build | artifacts.startResearch: main creates a research record and starts its research agent

Main's `ResearchService` (`apps/desktop/src/main/services/research.ts`) answers `artifacts.startResearch`: it checks
the project, the folder, `from` and the context chips before anything is created, creates the research record (a doc
with `ArtifactMeta.research`, version 1 the skeleton), files it, and starts its research agent through
`AgentsService.spawn(…, { research: true })`; a failed start deletes the record. `assertSpawnPurpose` accepts
`purpose: 'research'` only from main's research paths; a new conversation on a research record is a research agent
too; the MCP server learns which agents are research agents. The store keeps `research` through edits, moves and
rescans. Pages: [research](../pages/research.md), [artifacts](../pages/artifacts.md).
