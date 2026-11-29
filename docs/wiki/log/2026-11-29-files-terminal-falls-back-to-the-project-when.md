## [2026-11-29] build | Files terminal falls back to the project when its worktree is gone

New terminals in Files failed with "Path is outside the allowed folder" when the active file (or the
tree's checkout) belonged to an agent worktree that had since been removed (agent merged, discarded or
cleaned up): main drops the folder from its allowed roots, but the renderer kept the stale root.
`screens/Files/liveCheckout.ts` now keeps a checkout only while it is the project folder or a
non-orphaned worktree git still lists, else falls back to the project folder. Used by New terminal,
the tree (Open terminal here, Run), and Search. Page: [screen-files](../pages/screen-files.md).
