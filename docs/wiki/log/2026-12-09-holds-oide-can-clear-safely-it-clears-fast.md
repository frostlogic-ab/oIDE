## [2026-12-09] decision | Holds oIDE can clear safely, it clears: fast-forward main, retry skipped work

Two reasons Verified work stopped landing needed nobody's judgement but waited for a click or a restart: a main
checkout only behind its upstream (CI or release-please pushed to `origin/main`; a person ran Sync › Pull by hand),
and the local merge queue's in-memory skip list after a transient git failure (an `index.lock`, `EBUSY`) or a gate
that did not start again with main merged in.

Decision (ADR 0038 amendment 2026-12-09, "holds oIDE can clear safely, it clears"):

- `localMainCheck` names the upstream and its sha (`ff`) on `main_behind` when nothing else holds (clean, on the
  base branch, no merge in progress, not ahead). `LocalLandingService` then calls `GitService.fastForwardMain`
  (checks again under the push lock, `git merge --ff-only <sha>`), once per upstream sha, and looks again. Toast:
  "Pulled origin/main into main (fast-forward) so Verified work can land." Diverged, dirty or mid-merge still hold.
- Skips for a reason that clears (`SkipRecord.tries`) are tried again when main's HEAD moves (`mainHead`) or after
  15 minutes, at most 3 tries per (agent, fingerprint); the third failure is told once ("oIDE tried 3 times to land
  <title> and stopped: … Merge it from Review."). Conflicts, Needs a person and Won't do keep their rules.
- Telemetry: `local_landing` outcomes `fast_forwarded` and `retried`.

Pages: [verification](../pages/verification.md), [git-worktrees](../pages/git-worktrees.md),
[telemetry](../pages/telemetry.md).
