## [2026-12-07] build | Plan with an agent: screenshots with the goal

A goal is often easiest to explain with a picture (a broken layout, a mockup, an error dialog), so the
**Plan with an agent** dialog now takes screenshots like the Agent panel and Spawn do: pasted or
dropped into the Goal (plain text still pastes as text) or picked with **Add image** next to the
Context row, shown in an `AttachmentTray` under the Goal and removable there.

- `artifacts.planBoard` takes `attachments` (`MessageAttachments`, the limits of `artifacts.startAgent`);
  `ArtifactAgentService.plan` passes them to `spawn`, which checks them with `validateAttachments` and
  sends them with the planning agent's first message, so the Agent panel shows them there.
- `boardPlanBrief` gets `images`: with any, one line under the goal tells the planner the person attached
  N screenshots and to use what they show. Out of scope: copying the screenshots into the cards.
- Telemetry: `board_plan_started` gains `images` (CountBucket of image attachments; never their content
  or names).
- `AttachFileButton` takes a `label`; `ContextChips` takes `trailing` controls for the end of its row.

Pages: [kanban-boards](../pages/kanban-boards.md) (Plan with an agent), [telemetry](../pages/telemetry.md).
