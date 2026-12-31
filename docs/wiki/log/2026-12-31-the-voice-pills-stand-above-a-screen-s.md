## [2026-12-31] build | The voice pills stand above a screen's lower bar

After talking in [setup](../pages/setup.md#the-screen) and going on, "Sent: …" lay over the bar with Back and Continue. `VoicePill.tsx` and
`VoiceOutPill.tsx` now add `--toast-lift` to their distance from the bottom, as toasts do, so this holds on every screen that sets it. Without
a lift they stay at 38 px, and an offer at 84 px. On a phone nothing changed. `e2e/setup-voice.spec.ts` measures both places.
