## [2026-12-27] build | Board cards say how their agent is doing, and the card panel opens Review

A board card showed its agent as a coloured dot, with a status code such as `needs-permission` on hover. Now the tile and
the card panel say the newest agent's state in words (Working, Checking, Fixing, Verified, Needs you, else the Wall's
label), with the gate's round and reason in the tooltip:
[kanban-boards › What the agent is doing](../pages/kanban-boards.md#what-the-agent-is-doing).

- The card panel has **Open review** on submitted work that is ready or waits for the person.
- Permissions and questions read Needs you but get no Open review: they are answered in Focus.
- No new telemetry: opening Review is already counted as a screen view.
