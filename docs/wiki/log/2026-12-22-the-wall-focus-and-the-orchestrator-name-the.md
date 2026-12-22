## [2026-12-22] build | The Wall, Focus and the orchestrator name the job an agent waits on

"Waiting on a job" did not say which job, so a publish and a dev server looked the same. A `waiting-on-job` tile now
has its own body (`job` in `tileBodyKind`): the last message, then "Publish the emulator image · running 4m 10s · and 1
more", which opens the command in Focus. Focus's agent list says "Waiting on <job>", and `agent_read` / `agents_list`
return `runningCommands` (label and start time, at most 5). A job the tracker did not see start reads "Waiting on a
background job" with the time since `jobWaitSince`. `commandLabel` moved to `@oide/protocol` (main needs it too), the
other command helpers and the second clock to the renderer's `lib/`. No new telemetry event: the click only opens Focus.
Pages: [Wall](../pages/screen-wall.md), [Focus](../pages/screen-focus.md), [orchestrator](../pages/orchestrator.md),
[MCP server](../pages/mcp-server.md).
