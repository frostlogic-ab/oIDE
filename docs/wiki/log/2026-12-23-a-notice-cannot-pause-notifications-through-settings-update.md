## [2026-12-23] build | A notice cannot pause notifications through settings.update

`notifications.pause` was already refused in a turn the person's words did not start, but `settings.update` could write
the same setting, with no countdown while Bypass all permissions is on. In such a turn a patch that names
`agents.notifications.snoozedUntil`, or resets it from above (`agents: null`, `agents: { notifications: null }`), is now
refused whole with `NOT_ASKED_PAUSE_REFUSAL`, Bypass on or off (`patchesNotificationsPause` in
`packages/protocol/src/orchestrator-commands.ts`). The person's own turn and every other patch are unchanged. Updated:
[orchestrator](../pages/orchestrator.md#every-command-oide_commands-and-oide_invoke). No telemetry change:
`orchestrator_invoke` already records the command and that it did not succeed.
