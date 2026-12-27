## [2026-12-27] build | A microphone button starts and stops talking to the orchestrator

The person asked for it: a phone has no shortcut. `MicButton` ("Talk to the orchestrator") starts with one press and turns into
"Stop and send": in the top bar on touch devices, in the orchestrator panel's message row everywhere. The voice line has Send and
Cancel, names no key on a touch device, and leads to Settings when the switch or the model is missing. A touch device's page that
goes to the background closes the microphone and drops what was being said. The top bar's project switcher and actions scroll in a
narrow window.

- In web mode the `AudioContext` is made in the press, before the permission question, because it could not be tried on an
  iPhone whether Safari starts it later. **Not tried on a real iPhone or Android phone**: the manual checks are in
  [voice-in](../pages/voice-in.md#on-a-phone).
- No new telemetry event: `voice_press` with source `button` covers it.

Pages: [voice-in](../pages/voice-in.md#the-microphone-button), [web-mode](../pages/web-mode.md#the-microphone),
[orchestrator](../pages/orchestrator.md), [desktop-shell](../pages/desktop-shell.md), [telemetry](../pages/telemetry.md).
