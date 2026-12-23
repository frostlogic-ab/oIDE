## [2026-12-23] build | spannercg: the project menu follows the project's state

A project that had an index still offered only "Set up spannercg" on its right-click menu. The menu now goes by the project's state
(`none`, `busy`, `ready`, `failed`, `shared`): sync now, rebuild, status and remove for a project with an index, cancel while a job waits or
runs. Rebuild and Remove ask first and touch only what the question named. After Remove oIDE does not index the project again by itself.

oIDE drops only a graph that it published itself for that project and that no other project uses: a repo's own `spannercg.json` can name
any graph. So a graph someone published by hand stays, also on this computer, and the dialog says so
([ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), fourth amendment). An id from that file also never reaches `cmd.exe` unchecked.

For every extension: a command can answer `{ openSettings: true }` to open its part of Settings › Extensions, and a command that a project's
menu shows for some states only is not in Ctrl K, where it has no project.

Tried by hand on Windows 11 with spannercg 0.1.19, in the real app (`e2e/spannercg-menu-real.spec.ts`): the menu went from busy to ready
during one setup, through a rebuild, to Set up after a removal, and through a cancelled setup, without a restart. Rebuild and `uninit` worked after
oIDE had ended the background process of a running server. Not tried by hand: dropping a graph from a real Spanner Omni through the menu
(stand-in and earlier recordings only), Cloud Spanner, macOS and Linux.

No new telemetry: `extension_project_command_run` and `builtin_extension_status` already count these commands and how they end.

Pages: [extensions](../pages/extensions.md).
