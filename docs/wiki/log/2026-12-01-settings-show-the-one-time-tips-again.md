## [2026-12-01] build | Settings: show the one-time tips again

One-time teaching tips showed once, ever, with no way back. Settings › Appearance now has a
**Teaching tips** row ("N of M seen") with **Show tips again**: it saves `ui.tipsSeen: []` through the
settings store and toasts "Tips will show again as you use oIDE" (disabled when nothing was seen).
No new mechanism: `OnceTip` already reads `tipsSeen`, and each tip shows once more at its moment,
still one at a time. One fix in `OnceTip`: a tip closed earlier in the same window (the header's
`commandbar.intro`, mounted for the whole session) kept its "closed here" flag, so it now clears that
flag when its id goes from seen to not seen.

Review fixes: a tip now also waits for its window to have focus, so after a reset two open windows do
not both show `commandbar.intro`. The row clears the local `tipsSeen` before saving, so a tip that
shows meanwhile (`markTipSeen` writes the whole list) does not write the old ids back. A tip on screen
during the reset is saved again. Ids from a newer oIDE stay in the list.

Telemetry: `tips_reset` (renderer, `seen` = how many known tips had been seen). Pages:
[design-system › Teaching tips](../pages/design-system.md#teaching-tips),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
