## [2026-12-27] build | Each landing hold has the button that fixes it

A hold of the merge queue offered Show changes or nothing: no button without accepted checks, and Show changes after a
refused push or without an upstream, where there is nothing to see. After a refused push only Pause then Resume, for
every project, tried again.

- `localLandingHoldActions` (protocol) maps every hold to its actions; the board strip and Review draw them with one
  component ([kanban-boards](../pages/kanban-boards.md#ui)). A test fails for a hold with none.
- New command `landing.retry { projectId }`: Try again after a refused push runs that project's queue once and holds
  again when refused ([verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work)). The
  orchestrator needs a person's confirmation for it, since it pushes.
- Review and accept checks only opens the project's Checks block; accepting still asks in the native dialog. Accepting
  or saving checks now wakes the queue at once instead of at its next look.
- The ten-minute warning offers Show changes only for a hold that has it.
- Telemetry: `local_landing` outcome `push_retried` ([telemetry](../pages/telemetry.md)).
