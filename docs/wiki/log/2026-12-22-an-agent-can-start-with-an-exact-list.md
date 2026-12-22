## [2026-12-22] build | An agent can start with an exact list of extensions, including none

An empty `AgentSpec.extensions` means every extension on for the project, so main could not start an agent with none.
`AgentSpec.extensionsOnly: true` makes the list exact: `ExtensionsService.agentConfig` then filters by it even when it is
empty. It only narrows, and custom MCP servers stay. `agents.spawn` refuses the field unless Autopilot starts the agent.
Autopilot does not set it yet; the per-project allow list will ([protocol](../pages/protocol.md),
[desktop shell](../pages/desktop-shell.md)). No telemetry change: nothing a person does has changed.
