## [2026-12-22] build | Project menu items depend on the project's state

An extension's items on a project's right-click menu were fixed in its manifest, so a project that was already set up
still offered "Set up". `contributes.menus` entries now take `when` (state names) and `danger`, and host code sets a
project's state with `ctx.menus.setProjectState` (API 1.1.0). Main stores the last state per extension and project and
drops it when the project is removed or the extension uninstalled.

The state is for display only: running a command does not check it, so handlers still check for themselves. No new
telemetry: `extension_project_command_run` already counts these commands, and state names are an extension's own text.

Pages: [extensions](../pages/extensions.md).
