## [2026-12-28] build | New project, the folder picker and small dialogs fit a phone

They were made for a mouse. Described in [new-project](../pages/new-project.md#on-a-phone),
[web-mode](../pages/web-mode.md#dialogs-on-a-phone) and [design-system](../pages/design-system.md#teaching-tips).

- The picker fills the visible window: 44px rows, the whole path as text, Select this folder in view above the keyboard.
- New project has one column; its buttons and a clone's progress stay in view.
- Decision: a question of web mode that does not fit must be read to its end (Read on) before its yes works. On a phone the text
  looked complete where the window cut it. Phones and touch only.
- The shortcuts overlay says first that it needs a hardware keyboard. Research and What's new scroll as one.
- Tips stand on a side where they fit (left and right never did on a phone) and have their own words by touch (`byTouch`).
- `phone-dialogs.spec.ts`. At 1280px the dialogs were compared with the build before: the same but for rendering noise.
  Not checked on a real iPhone or Android phone.
- Found, not fixed here: Cancel clone waits for a server that does not answer; the picker has no side padding on a wide window.
- No telemetry event: the actions are already counted (`project_added`, `tip_closed`).
