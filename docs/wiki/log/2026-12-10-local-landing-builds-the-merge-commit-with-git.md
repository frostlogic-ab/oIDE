## [2026-12-10] decision | Local landing builds the merge commit with git, off the project folder

ADR 0038 amendment "Landing does not go through the project folder". Local landing no longer merges in the main
checkout: `GitService.landCommit` builds the merge with `git commit-tree <branch>^{tree} -p <target> -p <branch>`
(the verified tree, read back), the target (`<remote>/<base>` with push, else the local `<base>`) moves only as a
fast-forward (a plain push; else the checkout's `merge --ff-only` or `update-ref` compare-and-swap), and a checkout
of `<base>` follows best effort. Local changes, another branch or local commits in the project folder no longer hold
the queue; with push on, a checkout that cannot follow is said once (`checkoutBehind`); with push off, an overlap
skips only that agent. A push rejected as non-fast-forward is main moving (`remote_moved`), not `push_refused`.
Revert this merge is built the same way on git 2.40+. The fast-forward of a main only behind (2026-12-09) is gone.
Pages: [verification](../pages/verification.md), [git-worktrees](../pages/git-worktrees.md),
[telemetry](../pages/telemetry.md).
