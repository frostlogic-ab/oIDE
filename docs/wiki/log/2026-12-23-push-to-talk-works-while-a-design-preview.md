## [2026-12-23] build | Push to talk works while a design preview or an extension panel has the focus

After a click inside a design preview or an extension panel, push to talk did nothing: keys go to the iframe, and the
global shortcut is off while the window has focus. Main now watches each window's keys (`before-input-event`,
`main/voice/push-to-talk-frame.ts`) while a child frame has the focus and sends that window `voice.event` `press`,
`release` or `cancel`. The combo matching moved to `packages/protocol/src/key-combo.ts`, shared with the keymap.

The plan was to block the key-down. It is passed through instead: after a prevented key-down Chromium drops the key-up,
so the hold would never end and the microphone would stay open. The shortcut's key-up is blocked, so Space does not click
the iframe's focused button. No telemetry change: `voice_utterance` already counts these sessions.

Pages: [voice-in](../pages/voice-in.md).
