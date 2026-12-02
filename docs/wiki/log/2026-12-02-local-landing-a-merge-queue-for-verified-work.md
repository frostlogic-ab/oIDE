## [2026-12-02] build | Local landing: a merge queue for Verified work

Decision first: the project's owner approved an exception to ADR 0038's "oIDE never merges by itself", with
merge **and** push, recorded as the ADR's amendment
([ADR 0038 › Local landing](../../adr/0038-landing-policy.md#local-landing-a-merge-queue-for-verified-work)).
Until now "a merge queue for local merges" was out of scope; this repository lands work with oIDE's own Merge
and a push, so the forge landing steps never fired here.

Built: Settings › Projects › "Merge Verified work into main on this machine" (and "And push main"), per
project, off by default, confirmed in main. `LocalLandingService` takes Verified work oldest first, one at a
time: merges main into the agent's worktree, has the verification gate check that merged tree again, and only
then merges into the main checkout the way the Merge button does (pinned to the commit its last check
approved) and pushes. Failed checks on the merged tree are a normal gate round; the queue moves on. The status
bar shows the queue next to Autopilot with Pause; each merge's toast offers Revert this merge (a revert commit,
never a reset). New `local_landing` telemetry event.

Pages: [verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work),
[git-worktrees](../pages/git-worktrees.md), [telemetry](../pages/telemetry.md).
