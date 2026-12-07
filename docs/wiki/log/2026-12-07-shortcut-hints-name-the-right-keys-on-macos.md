## [2026-12-07] build | Shortcut hints name the right keys on macOS

`modEnterLabel()` in `apps/desktop/src/renderer/src/lib/bridge.ts` (next to `isMac`) returns "⌘ Enter" on macOS and
"Ctrl+Enter" elsewhere. The Plan with an agent dialog's Goal hint ([kanban-boards](../pages/kanban-boards.md)), the
Focus composer's Send button title and the queued goal editor's hint ([screen-focus](../pages/screen-focus.md)) use
it; the Files language-server status tip names ⌘⇧O instead of Ctrl+Shift+O for symbols on a Mac. Tests mock the
platform next to each component.
