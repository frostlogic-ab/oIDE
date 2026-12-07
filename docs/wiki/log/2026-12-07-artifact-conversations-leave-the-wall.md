## [2026-12-07] decision | Artifact conversations leave the Wall

An artifact agent (the Agent panel's agent, "Edit <artifact>", a board's "Plan: …") was an ordinary Wall agent
(ADR 0017's first Consequence): it mixed chats about a design or board into the Wall's counts, filters, J / K / N
and Needs you, New conversation sent it to the Wall's Archived view with "Archived …" and "…is back on the Wall",
and tiles grew Open artifact and Commit just for it. ADR 0017 now has an amendment (2026-12-07): its home is the
artifact's Agent panel.

- Off the Wall: `onWall` in `stores/agents.ts` keeps it out of the tiles, filter counts, the Projects sidebar,
  J / K / N and Focus's list; the store's `listArchived` takes `artifactAgents: false` for the Archived view;
  Review shows none; the Wall tile's artifact body and footer are gone. Agents it starts with `agents_start`
  stay on the Wall.
- Attention still reaches the person: `artifacts.openRequested` (main, on a desktop notification click), a
  needs-you count on the rail's Artifacts item, working / needs-you dots on grid cards, and Open on its toasts,
  all through `openArtifactAgent` (panel showing). The Command bar still finds it and opens the artifact.
- New conversation says "New conversation. The earlier one is in History"; Undo brings it back into the panel.

Pages: [../pages/screen-wall.md](../pages/screen-wall.md), [../pages/screen-artifacts.md](../pages/screen-artifacts.md),
[../pages/artifacts.md](../pages/artifacts.md).
