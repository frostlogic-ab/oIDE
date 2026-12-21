## [2026-12-21] build | Extensions put commands on a project's right-click menu (contributes.menus)

New contribution point `contributes.menus: [{ command, context: 'project' }]`. The Projects sidebar's
right-click menu lists, under its own separator above Remove, the menu commands of extensions on for
that project (`projectMenuCommandsFor`, labelled with the command's title). Choosing one calls
`extensions.runProjectCommand { commandId, projectId }`: main finds the extension whose `menus` names
the command, checks it is on for the project (else `not_found`), and runs the host command with
`{ projectId, projectPath, projectName }` from its own project list; the renderer never sends a path.
The result toasts like a deploy target's. A manifest whose `menus` names a command missing from
`contributes.commands` is refused. Telemetry: `extension_project_command_run` (`builtin`, `outcome`).
Unblocks the spannercg "Set up spannercg" project menu item.

Pages: [extensions](../pages/extensions.md), [telemetry](../pages/telemetry.md).
