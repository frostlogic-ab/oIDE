## [2026-12-15] build | Artifacts: select several artifacts and folders, move or delete them together

Artifacts grid: Ctrl/Cmd-click toggles, Shift-click picks a range in the order shown, Ctrl/Cmd+A picks everything shown,
Esc or an empty-space click clears (`selection.ts`); another folder, kind, project or search starts with nothing
picked. The route's artifact stays the primary. With several picked, the detail pane sums them up with Move to
folder…, Move to parent folder, Delete… and Clear selection; a picked item's drag and right-click menu act on them all.
A bulk Delete names the first ten, deletes artifacts one by one and skips (and names) any an agent works on; folders go
as from their menu. No new telemetry: `artifacts_filed` already carries the count. Pages:
[screen-artifacts › Selecting several](../pages/screen-artifacts.md#selecting-several).
