## [2026-12-14] build | Background commands tracked in the agent summary

`AgentSummary.backgroundCommands` (default `[]`) now holds one `BackgroundCommandInfo` per command an agent left
running: CLI id, starting tool call, the subagent that started it, command, status (`running` → `done` / `failed` /
`timed-out` / `stopped`), timeout, exit code and the last 4 KB of output. agent-core's new `BackgroundCommandTracker`
builds it from the events, next to `SubagentTracker` in the reducer; `backgroundTasks` stays as the count.

- Events (additive): `background-tasks.tasks`, `subagent-task.taskType` / `.backgrounded` / `.outputFile`,
  `tool-result.exitCode` (Codex, agy) and `.backgroundTaskId` (Claude Code). Events stored before them still give the
  same records (the tracker falls back to the result text).
- Codex and agy have no launch notice: a command call still open when its turn ends is a background command.
- The process exiting, or a new reducer for a restored or unarchived agent, stops what was running.
- Tests: `background.test.ts` replays every `real-background*` recording of Claude Code 2.1.333, Codex 0.172.0 and
  agy 1.5.30. The subagent case re-tags the finish recording as a subagent's stream: no recording has a subagent
  start a background command yet.
- Pages: [agent-supervisor](../pages/agent-supervisor.md#background-commands), [protocol](../pages/protocol.md),
  [cli-integration](../pages/cli-integration.md#background-commands), [codex](../pages/codex.md#background-terminals),
  [antigravity](../pages/antigravity.md#background-commands).
