## [2026-12-12] build | IPC artifacts.move with busy checks and artifact_moved telemetry

`artifacts.move { id, location, projectId? }` (strict input) moves an artifact between Personal and its
project's repository through the store's `move`. Main refuses with `busy` while a retrieval runs or one of
the artifact's agents is on a turn (the same `WORKING` statuses as the artifact commit), needs a project
for `repo` (`invalid_input`) and a known one when given (`not_found`). After the move the repo folder is a
known root, preview drafts are dropped and thumbnails forgotten; the store's `change: 'moved'` refreshes
open views. New telemetry: `artifact_moved` (`to`, `kind`, `versions` bucket) and `artifact_move_refused`
(`reason`). The dev mock supports the command for the UI card that follows. Pages:
[artifacts](../pages/artifacts.md) (IPC), [telemetry](../pages/telemetry.md).
