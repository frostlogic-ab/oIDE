## [2026-12-27] build | Talking to the orchestrator does not take the window

While the orchestrator drove, holding push-to-talk counted as the person taking the window, because Ctrl goes down first, and
so did a click on a voice pill, for example Stop while it speaks. Neither does now
([Drive or background](../pages/orchestrator.md#drive-or-background)).

- `watchPersonInput` leaves out a modifier key alone and the push-to-talk shortcut, whatever Settings says it is. The match is
  the voice controller's own (`isPushToTalk`), plus the shortcut's key repeating after its modifier was let go first.
- `VoicePill` and `VoiceOutPill` carry `data-orchestrator-ui` in every state.
- Any other key, a click on a screen, a scroll and Esc still take the window.
