## [2026-12-21] build | Settings › Orchestrator tab

Settings › Orchestrator now holds every `OrchestratorSettings` option: on/off (starts or stops the service), the CLI,
model and effort, drive or background and drive speed, the voice mode with the cloud key field, listening (push to
talk through the shared Keyboard shortcuts recorder, wake word, microphone, speech model with download sizes, start
before I finish talking), speaking (the video export voice picker), the approval countdown (3 to 15 s) and the
events switch. `orchestrator.setRealtimeKey` now stores the person's own cloud voice key in the secrets store
(`voice:<provider>`, `safeStorage`); only whether one is stored comes back. The eighteen `orchestrator.*` keys join
`setting_changed`. Pages: [screen-settings](../pages/screen-settings.md#settings--orchestrator),
[orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
