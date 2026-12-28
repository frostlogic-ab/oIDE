## [2026-12-28] build | Terminals work on a phone: a key bar, a clipboard box and links

A phone's keyboard has no Esc, Tab, Ctrl or arrows, so nobody could sign in to an agent CLI from a phone. By touch every terminal now
has a bar with those keys, Copy and Paste ([phone › Terminals](../pages/phone.md#terminals), [Focus](../pages/screen-focus.md)), a box
that stands in for the clipboard on a plain HTTP page, links that open or copy whole also where they wrap, tabs with a visible
44px Close, and a sign-in dialog that keeps its last line above the keyboard. With a mouse nothing differs.

- Learned from the real `claude` 2.1.358 at 49 columns: it breaks its sign-in link at the width itself (no xterm wrap), so rows are joined by their shape.
- Terminal links go through `shell.openLink` ([security](../pages/security.md#window-hardening), ADR 0044 amended); new event
  `terminal_bar_used` ([telemetry](../pages/telemetry.md)).
- Fixed on the way, because the bytes must be in order: typing in web mode could arrive garbled, each write being a request of its own.
- Left for cards of their own: a finger cannot scroll a terminal back (xterm 6). Not checked on a real phone.
