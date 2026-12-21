## [2026-12-21] build | The orchestrator's own permission prompts show in its panel

When the orchestrator's CLI asked for permission, no screen showed the request: the panel only said "Waits for you".
Its panel now shows the prompt (Allow once, Deny) or the AskUserQuestion form between the transcript and the text box,
through Focus's `PermissionPrompt`, which gained `shortcuts` and `always`. No Always: the supervisor drops
`suggestedRule` for the orchestrator after the check that applies Settings › Permissions. `promptOnScreen` is true for
it only while its panel is open or pinned; otherwise the toast shows on every screen with Open, and Open or a click on
the desktop notification (`orchestrator.event { kind: 'open-panel' }`) opens the panel. The unused `useNeedsYou` and
`orchestratorPrompts` are gone. No new telemetry event: `permission_answered` covers the answer, `orchestrator_panel`
the panel opening.

Pages: [orchestrator](../pages/orchestrator.md#the-top-bar-button), [agent supervisor](../pages/agent-supervisor.md),
[desktop shell](../pages/desktop-shell.md), [telemetry](../pages/telemetry.md).
