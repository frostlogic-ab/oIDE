## [2026-12-22] build | Autopilot's agents can be limited to chosen extensions, per project

Every agent Autopilot started got every extension on for the project, with nobody there to pick. New local setting
`agents.autopilot.extensions[projectId]`: an exact allow list (`[]`: none); a project not listed starts as before.
`AutopilotService.startNext` passes it with `extensionsOnly` for approved cards and the fixer of a failing main. One block,
`ProjectAutopilotExtensions.tsx`, edits it in Settings › Projects › Autopilot and on the Autopilot screen's Build stage. The
Changes tab records `builder_extensions` as `all` or a number, and telemetry gets the setting's key only, never an id.
Known limit: extensions that only `.oide/extensions.json` turns on are not offered in the block.

Pages: [autopilot](../pages/autopilot.md), [screen-autopilot](../pages/screen-autopilot.md),
[screen-settings](../pages/screen-settings.md), [security](../pages/security.md), [telemetry](../pages/telemetry.md);
[ADR 0039](../../adr/0039-autopilot-dispatch.md), amendment 2026-12-22.
