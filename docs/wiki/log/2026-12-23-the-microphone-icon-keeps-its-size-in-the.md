## [2026-12-23] build | The microphone icon keeps its size in the speech model offer

In the voice pill's download offer the long text squeezed the microphone icon to a dot. `MicIcon` in `VoicePill.tsx` now
carries `shrink-0` itself, so no line of the pill can squeeze it; the error and opening lines no longer set it on their
own. The offer's text and buttons are unchanged.

Telemetry: nothing new (a layout fix).

Pages: [voice-in](../pages/voice-in.md) (no change needed).
