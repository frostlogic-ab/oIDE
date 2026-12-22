## [2026-12-22] build | The bell menu says a pause also silences the orchestrator

A pause from the status bar bell already silenced the orchestrator's voice, but the window spoke only of desktop
notifications. While the orchestrator is on, the bell menu now has one disabled line: "Also silences the orchestrator",
or "Pop-ups and orchestrator voice paused until 14:30" while paused. Its panel says "Voice paused until 14:30. Resume
from the bell in the status bar." The bell's teaching tip and the descriptions of Speak replies and Notify me when an
agent say it too, and the command bar entry is found by "voice", "orchestrator" and "speech".

Text only: the bell and its command bar entry stay the only pause controls in the window. The timer that re-renders the
menu when the pause ends is now `useSnoozedUntil` (`lib/snooze.ts`), shared with the panel. No new telemetry:
`notifications_snoozed` already counts pauses.

Pages: [desktop-shell](../pages/desktop-shell.md), [orchestrator](../pages/orchestrator.md#the-top-bar-button),
[design-system](../pages/design-system.md#teaching-tips), [screen-settings](../pages/screen-settings.md).
