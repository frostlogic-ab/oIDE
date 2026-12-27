## [2026-12-27] build | Starting and scheduling an agent works on a phone

On a phone Spawn agent, the models and the permission modes were cut off.
[screen-spawn](../pages/screen-spawn.md#on-a-phone) describes what it is now.

- Spawn covers the visible window. Spawn agent has a row of its own in the footer; everything else is in one or two columns.
- The browser's Back left oIDE and took the draft with it. It closes what is on top now, and asks when something was typed.
- The schedule dialog's buttons moved from the end of its form to the dialog's footer, so they stay in view above the keyboard.
- `phone-spawn.spec.ts`, with the agy and Codex replayers. At 1280px Spawn (each CLI, all sections open) and the schedule dialog
  were compared with the build before, pixel by pixel: the same. Not checked on a real iPhone or Android phone.
- The tab of a minimized draft is 22px high in the status bar; the phone's frame is its own card.
- No telemetry event: the actions are the ones already counted (`spawn_dock_used`, the agent and schedule events).
