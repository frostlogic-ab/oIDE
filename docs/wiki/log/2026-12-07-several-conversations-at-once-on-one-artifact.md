## [2026-12-07] build | Several conversations at once on one artifact

An artifact used to allow one live agent: Plan with an agent ended a board's chat (or asked to Stop and
plan), and New conversation ended the current one. Now an artifact has up to
`MAX_LIVE_ARTIFACT_CONVERSATIONS` (3) live conversations at once ([ADR 0017](../../adr/0017-artifact-agents.md),
amendment 2026-12-07). `artifacts.startAgent`, `artifacts.planBoard` and `agents.unarchive` start or bring one
back alongside the others and refuse with `busy` only at the cap, naming one to end; `planBoard` lost its
`stop` input. The MCP server's write guard keeps them from overwriting each other's versions.

The Agent panel gets a conversation switcher under its header: an ARIA tablist of the live ones (title,
status dot, a needs-you mark on one that waits while not selected; Ctrl/Cmd+Alt+← / → switch), the selected
one's menu with End conversation (to History, with Undo back as a tab) and New conversation. The selection
is kept per artifact (`feedbackStore`) and falls back to the newest; notifications, the rail and the Command
bar select the conversation they are about. History lists live ones first; Continue no longer ends anything.
The Plan dialog says which conversations keep going (a `role="status"` note, as the replace notice it supersedes), or which one to end at the cap; Start new conversation and Stop and plan are gone. Telemetry:
`board_plan_started` swaps `replaced` for `alongside`; `artifact_agent_started` gains `alongside`.

Pages: [artifacts](../pages/artifacts.md#several-conversations-at-once),
[screen-artifacts](../pages/screen-artifacts.md), [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent),
[telemetry](../pages/telemetry.md), [desktop-shell](../pages/desktop-shell.md).
