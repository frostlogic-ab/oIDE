## [2026-12-15] build | Tell the person when Auto mode stopped an agent

A turn that ends on an action Auto mode blocked (`AgentSummary.autoBlocked`) used to end like any other: an artifact
agent became Ready for review and the notice said so. Now `waitsAfterAutoBlock` (`@oide/protocol`) marks that turn end
as waiting on the person. Main sends a warning toast "<title> stopped: Auto mode blocked <what>" and a desktop
notification, in place of "ready for review" / "has a question". They use `kind: 'needs-permission'`, so Open shows the
agent or its artifact's Agent panel, and follow the Needs permission setting and Do not disturb. Each block is told
once. The agent counts on the app icon badge, is Needs you on the Wall (`isNeedsYou`, never Review) and carries the
Artifacts rail / grid / tab needs-you mark (`artifactAgentWaits`) until the person writes or changes the mode.
Telemetry: `agent_auto_blocked` (artifact, count bucket, CLI). An integration test replays `real-auto-denied.jsonl`
for an artifact agent.

Pages: [desktop-shell](../pages/desktop-shell.md), [screen-wall](../pages/screen-wall.md),
[screen-artifacts](../pages/screen-artifacts.md), [agent-supervisor](../pages/agent-supervisor.md),
[telemetry](../pages/telemetry.md).
