## [2026-12-22] build | Pausing notifications silences the orchestrator's voice

The status bar bell's pause (`agents.notifications.snoozedUntil`) now also covers what the orchestrator says aloud: its
`say` lines, spoken replies, the "heard you" earcon, the line of an approval countdown and the cloud voice. Starting a
pause stops speech at once (`VoiceOutStopReason` `paused`); the turn goes on and replies show in the panel. It still
listens. No new control or setting: one shared check, `notificationsPausedUntil`, read at each line, so speech comes back
when the time is up. A countdown with no window open is denied (`denied-no-ui`) even with a voice session, since nobody
would see or hear it ([voice-out](../pages/voice-out.md), [realtime-voice](../pages/realtime-voice.md),
[orchestrator](../pages/orchestrator.md), [desktop-shell](../pages/desktop-shell.md)).
