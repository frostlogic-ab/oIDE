## [2026-12-02] build | Auto save in the Files editor

Editing a file in Files now writes it to disk a moment (1 s) after the last edit and before its tab
closes, so Ctrl/Cmd+S is no longer needed. New setting `editor.autoSave` (on by default) in a new
Settings › Editor section turns it off. The Save button shows only with Auto save off or after a
failed auto save. Pages: [screen-files](../pages/screen-files.md), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md) (setting key `editor.autoSave`, settings section `editor`).
