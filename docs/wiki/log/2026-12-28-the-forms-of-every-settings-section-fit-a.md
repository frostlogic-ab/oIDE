## [2026-12-28] build | The forms of every Settings section fit a phone

A section of Settings had the whole width of a phone, but model presets, checks, key fields and leftover worktrees were still
wider, and the shortcut recorders waited for keys a phone does not have.

- Forms stack and their fields take the whole row; leftover branches and worktrees are cards with the size and the deletes in view
  ([screen-settings](../pages/screen-settings.md#forms-on-a-phone)).
- On touch a shortcut recorder says that it needs a hardware keyboard and is left by a tap; Push to talk names
  [the microphone button](../pages/voice-in.md#the-microphone-button).
- Buttons, chips, checkboxes and swatches in the sections that were still 15 to 32px high are 44px for a finger.
- Settings' `<main>` is `relative`: the hidden text in it made the app itself scroll, and the top bar slid away.
- `e2e/phone-settings.spec.ts` opens every section's forms at 390 and 360px, on Settings filled by `e2e/settings-setup.ts`.
- No new telemetry: the same settings are saved by the same commands.
