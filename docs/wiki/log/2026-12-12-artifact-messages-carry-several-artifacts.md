## [2026-12-12] build | Artifact messages carry several artifacts

The `artifact` UserMessage now holds `artifactIds` (1 to `MESSAGE_ARTIFACT_LIMIT`, 10, no duplicates, in the
order picked) instead of one `artifactId`. Stored transcripts and specs with the old field still parse and are
normalised to a one-item list; a message with neither field, or both, is refused. `toStreamJson` writes one
artifact exactly as before and several as "Use these oIDE artifacts:" with one line each, in the CLI's own oIDE
tool names (Claude Code, Codex, agy). `composeMessage` takes `artifactIds`. This is the groundwork for attaching
several artifacts in the Composer and the artifact Agent panel. New telemetry event `artifacts_attached`
(where, count bucket). Pages: [screen-focus](../pages/screen-focus.md), [telemetry](../pages/telemetry.md).
