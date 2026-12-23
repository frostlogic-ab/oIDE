## [2026-12-23] build | Push to talk's shortcut is tried again, and oIDE says when it is taken

The global shortcut could be missing without a word: one refusal was final until a restart, nothing registered it when
oIDE opened without focus, and a shortcut with no modifier never worked from other apps. Now it is looked at once the
first window has loaded, tried again each time focus leaves oIDE (no timer), and tested when it is saved. Its state is in
`voice.status` and `voice.event { shortcut }`; Settings › Orchestrator says when it is taken or cannot be used from other
apps, and one toast per shortcut says it is taken.

The toast stays until closed: a refusal happens as the person leaves for the other app, so a timed one would be missed.
New telemetry event: `voice_shortcut { state }`. Checked once in the
built app on Windows, with a second process holding the shortcut (focus changes were simulated).

Pages: [voice-in](../pages/voice-in.md), [screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
