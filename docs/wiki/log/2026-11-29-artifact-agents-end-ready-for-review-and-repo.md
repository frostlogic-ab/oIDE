## [2026-11-29] build | Artifact agents end Ready for review and repo artifacts commit on request

An artifact agent's contract forbids `submit_for_review`, so every turn it ended showed "Has a
question" on the Wall, with a reply box and the header `project · project folder`. The agent had asked
nothing, worked in no project folder, and offered no way to finish. Now
([ADR 0026](../../adr/0026-artifact-agents-end-ready-for-review.md)):

- The reducer ends an artifact agent's turn that asks nothing (`asksUser`) as **Ready for review**;
  questions and errored turns are unchanged, and Resume goes back to it (`reviewStands`).
- Its Wall tile (`artifact-review`) shows the report, then Open artifact, Commit and Archive; the header
  says `artifact` ([screen-wall](../pages/screen-wall.md)).
- `artifacts.repoState` / `artifacts.commit` commit a repo artifact's folder, and only that folder, in
  the project folder, with the agent's trailer. Commit is offered on the tile and in the Agent panel
  ([artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md),
  [protocol](../pages/protocol.md)). `@oide/git` `status` takes optional pathspecs.
- Telemetry `artifact_committed { kind, files, with_agent }` ([telemetry](../pages/telemetry.md)).
