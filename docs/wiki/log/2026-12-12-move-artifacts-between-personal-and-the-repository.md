## [2026-12-12] build | Move artifacts between Personal and the repository

The open artifact's More actions (the Viewer and the BoardViewer) has **Move to repository…** or **Move
to Personal…**, worded by where it lives, so a design, doc or board can be shared with the team (or taken
back) without exporting and re-importing it: its id, versions and linking board cards stay. Not offered
on a linked artifact with no files yet; disabled with the reason while it is retrieved or one of its
agents works. `MoveArtifactDialog` shows the target `.oide/artifacts/<slug>/`, a project picker when the
artifact has none, and main's refusals inline. After a move to the repository the toast offers Commit
(`commitArtifact`, shared with the Commit button); after a move to Personal it says the folder's removal
waits in Source Control. The headers and grid cards now say "in the repo" or "personal", and the
design-rules refusals point at More actions › Move to repository. No new telemetry: main's
`artifact_moved` and `artifact_move_refused` already answer how moves are used. Pages:
[screen-artifacts](../pages/screen-artifacts.md).
