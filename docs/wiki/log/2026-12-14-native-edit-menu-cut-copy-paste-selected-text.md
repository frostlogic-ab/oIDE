## [2026-12-14] build | Native edit menu: Cut / Copy / Paste, selected text and links on right-click

Right-click in the app window now shows a native edit menu (`apps/desktop/src/main/edit-context-menu.ts`):
Cut / Copy / Paste / Select all in text fields, Copy for selected transcript text, Open link and Copy link
address on links, spelling suggestions when spellcheck is on. Open link goes through `shell.openLink`'s rule
(`security/open-link.ts`). Only the app's top-level page gets the menu, never artifact or extension iframes.
Surfaces with their own menu (Monaco, terminals, Files tree, Wall project row) keep it via `preventDefault`.
Pages: [desktop shell](../pages/desktop-shell.md), [security](../pages/security.md). No telemetry event.
