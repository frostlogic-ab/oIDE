## [2026-12-12] build | Video export agent: read-only design access, artifact_capture and video_export_finish

The agent that makes a design's video (ADR 0052) has its own role. `AgentSpec.purpose: 'video-export'` (main's video
export service only; Spawn, the Agent panel and agents are refused with `invalid_input`) is carried and persisted on
`AgentSummary` with `videoExport`; it takes a Max running slot and is not one of the design's 3 live conversations.
agent-core gives it `videoExportContract` instead of `artifactContract` (read the design only, scratch folder, npm and
the voice model download allowed, no cloud TTS, a take per render with `video_export_finish`, follow-ups make new
takes). The MCP server offers it only read tools, `artifact_capture` and `video_export_finish` (routed to a
`videoExport.finish` backend), and refuses its artifact and board writes and agent starts. See
[video-export](../pages/video-export.md), [artifacts](../pages/artifacts.md#mcp-tools-and-agents) and
[mcp-server](../pages/mcp-server.md).
