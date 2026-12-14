## [2026-12-14] build | Worktree cleanup never gets lost: durable intent, background sweep, gave-up entries kept

Several paths dropped a worktree delete on the first failure or left it for the next restart: a reviewer's, a
retrieval's or an artifact agent's delete that `Supervisor.archive` swallowed; `deleteWorktreeFolder` errors that were
no lock or denial; cleanup queue entries dropped after 20 tries; and the archived-agent sweep and the worktree-trash
sweep, which ran only at start (so After 7 days never happened for someone who keeps oIDE open for weeks).

Now every path that decides to delete a worktree stamps `wtcleanup:<agentId>` before the delete starts (a delete the
archive decided itself carries `decided: true` and goes whatever Settings says) and clears it only once the folder is
gone. A failed delete keeps the key with `tries` / `nextAt` (the cleanup queue's backoff). The `CleanupScheduler` tick
(every 5 minutes) now runs the archived-agent sweep and `sweepTrash` after the queue, one run at a time, tracked for
dispose. `deleteWorktreeFolder` queues any error that leaves the folder on disk inside the worktree roots (`lastError:
'other'`). The cleanup queue gives an `other` error 3 tries, and an entry it stops trying is kept, marked `gaveUp`,
listed in Settings › Diagnostics, skipped by the tick, and still removed by Retry now. Telemetry:
`worktree_delete_retried_ok` gained `source` (`queue`, `sweep`); `worktree_cleanup` counts `failed` once per agent.

Review round 1: a tick that lands while an archive is still deleting the folder no longer drops that agent's key (the
agent is live and not yet archived, so the sweep skips it; Unarchive drops the key itself), and a gave-up queue entry
whose folder the person deleted is dropped at the next start or tick.

Review round 2: a `decided` key left by an archive a quit cut short no longer deletes a folder the person later keeps.
The start-up sweep drops keys of agents restored on the Wall, and an archive that keeps its folder drops a decided key.

Pages: [git-worktrees](../pages/git-worktrees.md#how-a-worktree-is-deleted),
[reliability](../pages/reliability.md#windows), [telemetry](../pages/telemetry.md).
