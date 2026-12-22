## [2026-12-22] build | Autopilot's agents can start with their own model or preset, per project

Autopilot started every builder with Spawn's defaults, so unattended work could not have its own model. New local setting
`agents.autopilot.models[projectId]`: a focus preset or one model and effort for Claude Code, a slug for Codex and
Antigravity. `AutopilotService.startPlan` applies it (approved cards and the fixer of a failing main); Spawn, schedules,
reviewers and triage are unchanged, and a deleted preset or custom model falls back to the project's default. One block,
`ProjectAutopilotModels.tsx`, edits it in Settings › Projects › Autopilot and on the Autopilot screen's Build stage; the
Changes tab records it as `builder_models`, enum values only.

Pages: [autopilot](../pages/autopilot.md), [screen-autopilot](../pages/screen-autopilot.md),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md);
[ADR 0039](../../adr/0039-autopilot-dispatch.md), amendment 2026-12-22.
