## [2026-11-29] build | Ten features that fit oIDE: rename, run again, transcript copy and find, Wall search, shortcuts, notifications

Ten gaps next to existing features, filled in one change:

1. **Question notifications**: `has-question` now sends a toast and a desktop notification (Settings › Agents ›
   Notifications already said "or has a question" but nothing did). Own switch `hasQuestion`.
2. **App icon badge**: agents that need you counted on the dock / launcher icon; Windows taskbar flash
   (`Platform.setAttention`, Settings switch `badge`). See [desktop-shell](../pages/desktop-shell.md).
3. **Do not disturb**: status bar bell pauses desktop notifications for 1 h, 4 h or until tomorrow
   (`agents.notifications.snoozedUntil`); toasts still show.
4. **Rename agent**: `agents.rename` for Wall and archived agents; the user's title wins over `set_title`. See
   [agent-supervisor](../pages/agent-supervisor.md).
5. **Run again**: `agents.goal` + Spawn prefilled with the same project and goal. See [screen-focus](../pages/screen-focus.md).
6. **Copy transcript as Markdown** (Focus › More actions).
7. **Worktree actions** in Focus › More actions: copy branch, copy path, reveal folder, open in Files.
8. **Find in transcript** (Ctrl/Cmd+F in Focus), over the row model so off-screen rows are found.
9. **Wall search** (`/`): title, branch, project, latest activity. See [screen-wall](../pages/screen-wall.md).
10. **Keyboard shortcuts overlay** (`?`), with rebinds applied.

Eight new telemetry events ([telemetry](../pages/telemetry.md)), none with free text. Settings toggles in
[screen-settings](../pages/screen-settings.md).
