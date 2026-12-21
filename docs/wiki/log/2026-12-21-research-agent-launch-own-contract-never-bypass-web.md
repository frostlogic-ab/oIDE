## [2026-12-21] build | Research agent launch: own contract, never Bypass, web reads without a prompt

A research agent (`AgentSpec.purpose: 'research'`, ADR 0056) now has its own launch, enforced outside the prompt:
`researchContract` in place of the artifact contract, the project read-only through path rules, never Bypass
(launch, spawn and `setMode`), never starts agents; `researchWebRead` lets its WebSearch and WebFetch asks through
in Edit automatically and Auto; oIDE's MCP server lists it six tools and refuses the rest before any backend.
Pages: [research](../pages/research.md), [mcp-server](../pages/mcp-server.md),
[agent-supervisor](../pages/agent-supervisor.md).
