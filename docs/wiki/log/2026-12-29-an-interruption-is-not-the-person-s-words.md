## [2026-12-29] build | An interruption is not the person's words in the orchestrator's thread

Claude Code writes a user line `[Request interrupted by user]` (or `… for tool use]`) when its turn is stopped. Focus made
that the note "Interrupted by you", but the orchestrator's shared transcript took it as the person's words, so its panel,
thread search and handover note could have it. The rule is now `CLI_INTERRUPT_NOTE` in `packages/protocol/src/events.ts`,
used by both. A message that only mentions the words further on stays. Pages: [orchestrator](../pages/orchestrator.md),
[phone](../pages/phone.md) (the known fault is out of its table).
