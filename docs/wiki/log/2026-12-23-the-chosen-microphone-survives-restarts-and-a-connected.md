## [2026-12-23] build | The chosen microphone survives restarts, and a connected one listens while it is missing

Settings saves the microphone's name (`orchestrator.microphoneLabel`) with its id, and one function
(`chooseMicrophone.ts`) picks the device for every opening: the id, else the one device with that name (its new id is
saved), else the system default or another connected one. The pill then names both, once per disappearance; the choice
stays and is used again once it is back. A change in Settings swaps the open stream. An `OverconstrainedError` (empty
message) no longer ends with nothing on screen.

Measured on Windows with the built app: ids are visible before any microphone opens, so the permission check is not the
cause and is unchanged. Ids change when the profile's device salt is lost (a run on new user data killed before Chromium
wrote it, or cleared storage). A new id after every restart, as reported, was not reproduced.

Telemetry: only the new setting's key.

Pages: [voice-in](../pages/voice-in.md), [screen-settings](../pages/screen-settings.md),
[orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
