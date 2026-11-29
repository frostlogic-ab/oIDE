## [2026-11-29] build | Ten fixes to the automated git flows

Goal: git mostly on its own, from pulling to getting work onto main with a click, with conflicts
and CI failures handed back automatically. An audit of those flows found ten defects, fixed together:

1. Open pull request pushed commits only; the worktree's uncommitted files (shown in Review, merged
   by Merge locally) never reached the PR. `git.openPr` now commits them first
   ([screen-review](../pages/screen-review.md)).
2. Merge locally committed pending files under a working agent (Push to PR already refused). Both
   now share `refuseWhileWorking`.
3. Source control's PR cache was keyed by branch only, so two projects with the same `oide/<slug>`
   branch could show each other's PR, and one project's fetch cleared every project's cache.
4. A first push hard-coded `origin`; `pushRemote` now follows git's own choice (pushRemote,
   pushDefault, branch remote, the only remote) ([git-worktrees](../pages/git-worktrees.md)).
5. Push to PR, and with it every PR auto-fix push, failed when the PR branch moved on the forge.
   It now merges the remote branch in (`mergeRemoteBranch`, no rebase, no force) and pushes again.
6. The PR-conflict auto-fix predicted conflicts against a possibly stale `origin/<base>`; it fetches
   the base first ([screen-wall](../pages/screen-wall.md)).
7. Push on a behind or diverged branch showed git's raw rejection. A rejected push now fetches and
   offers Rebase or merge… or Pull ([screen-source-control](../pages/screen-source-control.md)).
8. After Merge locally the result still had to be pushed by hand from Source control; the success
   toast now carries Push <target>.
9. The "After 7 days" cleanup dropped its record before removing the worktree, so a removal that
   failed (a held file on Windows) was never tried again.
10. `git.reconcile` accepted agents of another project, the same agent twice, or one shared branch
    ([desktop-shell](../pages/desktop-shell.md)).

An independent review of the diff then found, and this change also fixes: a remote name from a
hostile `.git/config` (`--receive-pack=<cmd>`) reaching `git push` in option position via the new
`pushRemote` (now filtered with `isSafeRef`, plus `--end-of-options`); `branch.<name>.remote` of an
agent branch made from `upstream/main` steering its PR pushes to `upstream`; `isPushRejected`
matching branch names or hook refusals; merging into a branch other than the one pushed; merging a
force-pushed PR branch (duplicate commits); `merge.ff=only` breaking the merge; a missing
`Oide-Agent` trailer on that merge; concurrent manual and auto-fix pushes in one worktree; Open pull
request losing its idempotency under a working agent; and a 2-minute base fetch stalling PR lookups.

Telemetry: no new event; the existing `pr_autofix` outcomes (`pushed`, `push_failed`) already count
the auto-fix pushes this changes ([telemetry](../pages/telemetry.md) unchanged).
