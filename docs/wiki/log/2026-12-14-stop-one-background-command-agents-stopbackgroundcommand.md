## [2026-12-14] build | Stop one background command (agents.stopBackgroundCommand)

Built ADR 0054's Stop for one command an agent left running, without stopping the agent. IPC
`agents.stopBackgroundCommand {agentId, commandId}` answers the outcome (`stopped` / `failed` / `already_ended`), the
CLI and how long the command ran; an unknown or finished command is `not_found`. Claude Code gets the `stop_task`
control request, Codex `thread/backgroundTerminals/terminate` (its driver now initializes with `experimentalApi: true`),
and agy has the command's process tree ended, found only under the agent's own `agy acp` process
(`process-tree.ts`). Codex and agy agents get oIDE's "[Sent by oIDE] The user stopped …" line on their next message.
fake-claude replays the recorded stop for `stop_task`. New telemetry event `background_command_stopped`.

Pages: [agent-supervisor](../pages/agent-supervisor.md#stopping-one-background-command),
[telemetry](../pages/telemetry.md).
