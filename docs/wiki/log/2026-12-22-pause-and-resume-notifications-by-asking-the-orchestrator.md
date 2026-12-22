## [2026-12-22] build | Pause and resume notifications by asking the orchestrator

Two commands, `notifications.pause` (`{ minutes }`, 5 to 1440, or `{ until: 'tomorrow' }`) and `notifications.resume`, set
the same pause as the status bar bell ([desktop-shell](../pages/desktop-shell.md)). They run with no countdown, but only in
a turn the person's words started: otherwise they are refused with their own message, so text from an agent or a card
cannot hide prompts that wait. The contract and the feature map tell the orchestrator when to use them
([orchestrator](../pages/orchestrator.md#every-command-oide_commands-and-oide_invoke)). `snoozeEnd` and `nextMorning` moved
to `packages/protocol/src/settings.ts`, so "tomorrow" is the same 08:00 for both. No new telemetry: `orchestrator_invoke`
records the command name and whether it worked.
