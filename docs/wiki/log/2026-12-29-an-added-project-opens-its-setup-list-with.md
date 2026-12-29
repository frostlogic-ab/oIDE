## [2026-12-29] build | An added project opens its setup list, with a way back

A project opened, cloned or created in the New project dialog goes on to Settings › Projects with its setup list in view, trusted or not.
One that was open already only gets the toast. From Spawn the person stays there, and the toast's Set it up docks the draft first.

The `settings` route has a new option `from` (setup, or a board by id). It outlives the anchor, and the head of Projects shows Go on with
setup or Back to the board, in view while the page scrolls. No link passes a board yet: readiness does so on its own card.

Telemetry: `setup_opened` has a new `from`, `project`.

Pages: [new-project](../pages/new-project.md), [screen-settings](../pages/screen-settings.md), [setup](../pages/setup.md),
[telemetry](../pages/telemetry.md), [desktop-shell](../pages/desktop-shell.md).
