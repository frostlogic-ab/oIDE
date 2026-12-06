## [2026-12-06] build | Merge into main no longer held by the repo board

Board card "Doesn't automatically merge" (P0). In an Autopilot run on a project set to Merge into main (and
push), finished, checked and reviewed work stayed in Ready for review and a person merged it by hand. Cause:
the project's Autopilot board is a repo artifact (`<project>/.oide/artifacts/backlog/board.json`, tracked in
git). Every card Autopilot moves rewrites it, so the main checkout always had local changes and the local
landing queue held on `main_dirty` until someone committed the board ("chore: board updates").

`GitService.localMainCheck` now leaves out local changes under the project's `.oide/artifacts/`
(`REPO_ARTIFACTS_FOLDER` in `@oide/protocol`). Those files stay uncommitted and are never pushed by the queue;
a merge that would overwrite one is refused by git and fails closed. Any other change, a conflicted file or a
merge in progress still holds. See [verification](../pages/verification.md) (Local landing).
