## [2026-12-02] build | Settings › Projects: one collapsible panel per project

Settings › Projects listed every project's settings one after another, so with three projects open it was
hard to tell which settings belonged to which. Each project is now its own bordered, collapsible panel
(`ProjectPanels.tsx`): a header button with name, path (full path in a tooltip), summary chips (checks
count, landing mode, warnings such as "Can't read branch rules") and Trusted; the body groups **Checks**,
**Landing** and **Branches and worktrees**, collapsed by default except for a lone project or a deep link.
Unsaved check edits keep a panel open and show "Unsaved changes". Open/closed state is local UI state in
localStorage, not a setting. Six or more projects get a filter and Expand all / Collapse all.

Long descriptions are one line with the full text behind an info tooltip (`InfoTip`, the shared `Tooltip`,
which gained `anchorClassName`). The branch-rules line now says it plainly ("GitHub doesn't let oIDE read
main's rules on this plan, so oIDE won't ask it to merge.") with gh's message on a details line. Untrusted
projects show "Trust this project to set checks and landing." and no disabled controls; their panel keeps
only Branches and worktrees, which needs no trust.

No new telemetry event: Settings screen views are already counted, and opening a panel answers no product
question on its own.

Pages: [screen-settings](../pages/screen-settings.md#project-panels).
