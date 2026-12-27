## [2026-12-27] build | A landing hold gives the real reason

Two holds of the merge queue (push off) still said what they meant before 2026-12-10. "main has local changes" is really
an unfinished merge, rebase, revert, cherry-pick or `git am`; "the project folder is not on the base branch" is really a
base branch that does not exist on this computer. People committed or switched branch, and nothing moved.

- `landingTarget` now sends the cause: the operation, its conflicted files and the worktree when it is not the project
  folder (`main_dirty`), or the missing branch (`main_not_base`). `operationInProgress` returns which operation it is
  ([git-worktrees](../pages/git-worktrees.md)).
- The board, Review, the status bar, Settings › Projects, the ten-minute warning and `main.log` all use
  `localLandingHoldDetailText`, and the warning's next step is what ends the hold
  ([verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work)). Reverting a landed merge
  gives the same reason when it cannot run.
- No unfinished merge is claimed where none was seen: a failed look right before the merge just lands nothing, and Usage
  › Flow, whose recorded `main_dirty` time also covers work blocked by uncommitted files, names both causes.
- The hold codes are unchanged, so stored times and telemetry read as before; no new event.
