## [2026-12-07] build | Designs linked to board cards; builders get them as context

A kanban card can now link up to 10 designs or whiteboards (`BoardCard.designs`, ops `link_artifact` /
`unlink_artifact`, `designs` on `add_card` / `update_card`). The store refuses a new link that is not a
design or whiteboard of the board's project (or of no project), or a repo design of an untrusted
project (SEC-26), so every path is checked: the user's batch, an agent's `board_update`, a planning
agent (allowed on its own cards), Autopilot. The linked designs are part of what a person approves.
Start an agent and Autopilot give each visible linked design to the agent as a context chip and a brief
line ("read it with artifacts_read and build to match it"). The card panel has a Designs row
(thumbnail, open, Unlink, "Design deleted", Link a design…), board cards show the count, and a design
shows "On cards" back-links (`artifacts.designCards`). Telemetry: `board_design_linked`, area
`design_link`.

Pages: [kanban-boards](../pages/kanban-boards.md#designs), [screen-artifacts](../pages/screen-artifacts.md),
[mcp-server](../pages/mcp-server.md), [telemetry](../pages/telemetry.md).
