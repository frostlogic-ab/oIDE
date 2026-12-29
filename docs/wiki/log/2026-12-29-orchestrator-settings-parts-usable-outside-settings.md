## [2026-12-29] build | Orchestrator settings parts usable outside Settings

The on/off switch, the voice mode radios, the cloud key block, the push to talk row and the wake word row moved out of
`OrchestratorSection.tsx` into files of their own, so setup's Voice step can draw them instead of copying them, the key
handling included. The rule that a cloud mode is saved only once its key is stored is a hook (`useVoiceMode`), and the
switch returns why a start failed. Settings shows and saves the same. No telemetry change: the same commands are sent.
See [screen-settings](../pages/screen-settings.md#settings--orchestrator).
