## [2026-11-30] build | Project context menu in the Projects sidebar

Right click on a project in the Wall's Projects sidebar (or the Menu key / Shift+F10) now opens a
context menu ([screen-wall](../pages/screen-wall.md)): New agent…, the main checkout's git actions
(Fetch, Pull, Commit…, Push, Open in Source control, reusing the Source control actions and Commit
dialog, see [screen-source-control](../pages/screen-source-control.md)), Open terminal, Reveal in
File Explorer / Finder, Copy path, and two ways out.

**Remove from oIDE** keeps the folder (`projects.remove`, unchanged; it asks first only when agents
would go with the project). **Remove & delete folder** is the new `projects.delete` command: the user
types the project name and main checks it again, the project's agents are purged *with* their
worktrees (the removal hook now gets `deleteFiles`), then the folder goes to the system trash, so a
slip can still be undone. Main refuses a filesystem root or the home folder. If the trash step fails
(a program holds a file) the project stays removed and a warning says so. New telemetry event
`project_removed` (`delete_files`, `deleted`; [telemetry](../pages/telemetry.md)).
