## [2026-12-01] build | 27 more one-time teaching tips across the app

Went through every screen for spots that are easy to miss or to misread the first time, and gave
each a one-time teaching tip (29 tips in all now). The full list, with anchor, moment and message, is
the "Current tips" table in [design-system](../pages/design-system.md#current-tips). In short:

- Frame: the command bar trigger, and in the status bar the plan meter, "Rate limited", Tokens today
  (the only way into Usage) and the notifications bell ([desktop-shell](../pages/desktop-shell.md)).
- Wall: the triage keys, project scope and its right-click menu, Archived, and on tiles the
  permission buttons, Review diff, the context ring (only past the warn level), subagent chips and
  Resume ([screen-wall](../pages/screen-wall.md)).
- Focus: inspector tabs, the composer, plan comments ([screen-focus](../pages/screen-focus.md)).
- Spawn: Add context, Work in, Minimize ([screen-spawn](../pages/screen-spawn.md)).
- Source control worktree rows, Review's Send feedback and Merge locally, the Files branch picker,
  Artifacts' Give to an agent and History, board cards, Marketplace's Add custom.

The tip queue grew what so many tips need: a tip may be mounted many times (one per tile, card or
row) and only the first copy shows it (owners by `useId`); a 2.5 s pause between tips so a few due
at once never feel like a guided tour; a tip waits until its anchor is displayed, so it is not used
up while hidden; `inDialog` tips show over the dialog that holds their anchor (`TeachingTip`
`layer="dialog"`). The bubble now stops its pointer and key events from bubbling up the React tree,
so clicking a tip inside a Wall tile or board card never opens it. Telemetry needs nothing new:
`tip_closed` already takes any id in `TIP_IDS` ([telemetry](../pages/telemetry.md)).
