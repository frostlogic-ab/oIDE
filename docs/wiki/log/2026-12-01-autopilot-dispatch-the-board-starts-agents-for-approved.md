## [2026-12-01] build | Autopilot dispatch: the board starts agents for approved cards

Built Autopilot's dispatch station ([ADR 0039](../../adr/0039-autopilot-dispatch.md)): with Autopilot on
for a board (local switch, trusted projects, a native dialog the first time), main's `AutopilotService`
starts an agent for the next card a person approved into the queue column, one per evaluation, within
the governor (free slot and nobody queued, rate limit plus a 2 minute margin, usage ceiling, one start a
minute per account, starts per board per day, review limit, Pause). The approval is spent before the
spawn and only while the card reads as the goal was built from; the goal holds only the approved title
and body (`goalForCard` moved to `@oide/protocol`, `approvedOnly`); agents start in their own worktree,
never in Bypass, marked `AgentSpec.autopilot` (main only) and cannot start agents. UI: board header
switch and state line, "Next" chip, status bar with Pause / Resume, Wall and Focus badges, Settings ›
Agents › Autopilot. Telemetry `autopilot_toggled`, `autopilot_start`.

Pages: new [autopilot](../pages/autopilot.md); updated [kanban-boards](../pages/kanban-boards.md),
[agent-supervisor](../pages/agent-supervisor.md), [constraints](../pages/constraints.md),
[security](../pages/security.md), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md), the index; docs site `guide/agents-and-permissions.md`.
