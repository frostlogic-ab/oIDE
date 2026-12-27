## [2026-12-27] build | Spawn says when the chosen CLI cannot run

With Claude Code missing or signed out, only a small status bar chip said so: a person wrote a whole task and learned it
after pressing Spawn. Spawn (for the chosen CLI) and the empty Agents screen (when no CLI can run) now show a notice with
the fix: the install steps with Set path and Check again, or Sign in.

- Spawn agent stays enabled and leads to the notice, as does Ctrl/Cmd+Enter. Set path docks the draft first.
- Only known problems count. A sign-in nobody confirmed yet stops nothing.
- Found on the way: a Claude Code "signed out" never cleared before an agent started again, which the notice would have
  prevented. Opening the sign-in now clears it in main, as it already did per account for Autopilot.
- New event `cli_notice_used`.

Pages: [screen-spawn](../pages/screen-spawn.md), [screen-wall](../pages/screen-wall.md),
[claude-accounts](../pages/claude-accounts.md), [telemetry](../pages/telemetry.md).
