## [2026-11-30] build | Status bar shows the weekly plan window and reset times

The status bar and Spawn's account picker showed only the session percentage. The real CLI's
`rate_limit_event` names one window in `rateLimitType` but reports every window in `unifiedWindows`
(`five_hour` and `seven_day` together, each with its own utilization and reset), and the parser kept
only the named one. It now emits one `plan-usage` per window, the named window last so an agent's
`planUsage` is unchanged ([cli-integration](../pages/cli-integration.md)).

The account chip (and the single-account meter, now built from the default account's windows) shows
a Session and a Week meter. Hovering lists every window with its percentage and reset time plus a
countdown ("resets Mon 7 Dec, 09:00 (in 6 d 18 h)"). Status-bar tooltips were clipped by the bar's
`overflow-hidden` and never showed. They are portalled now. Spawn's account option reads
`Personal · Session 1% · Week 30%`, and its hint gives the picked account's reset times
([claude-accounts](../pages/claude-accounts.md), [desktop-shell](../pages/desktop-shell.md)).
No telemetry change: plan usage is account data and stays local.
