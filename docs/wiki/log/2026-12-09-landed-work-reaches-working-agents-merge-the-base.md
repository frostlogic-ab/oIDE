## [2026-12-09] build | Landed work reaches working agents: merge the base now when landed work touches your files

Most conflicts a person sees come from one branch landing while others that touch the same files are still
being worked on. Keep-current only helps agents that are already idle. Now, when the branch agents land on
moves, `LandedNoticeService` (main) tells each **running** branch agent whose changed files (uncommitted
included) the move touches to merge it in at its next natural stopping point. A move is a local merge into
the main checkout, or a fetch, pull or push that moves `origin/<base>`, e.g. after a merged PR. The agent
resolves the conflict itself, while its diff is small and its context fresh. `GitService.watchingBase`
compares the watched refs before and after and reports each move to `onBaseMoved`.

The notice is the `oide-notice` kind with `notice: 'landed'`. It says what landed (the agent and card when
known, else the short sha), names at most 10 files, says whether `git merge-tree` predicts a conflict with the
agent's committed work, and lists the steps: commit, `git fetch` for a remote base, `git merge <base>`, resolve
keeping both sides' intent, carry on, never rebase or force-push. One notice per agent per base move. Agents
with no overlapping file, idle agents and untrusted projects get nothing, and nothing goes out with Settings ›
Agents › Tell agents when they change the same files off. Hotspots are unchanged. New event
`landed_overlap_notice` (`conflicts`, bucketed file count).

Pages: [git-worktrees](../pages/git-worktrees.md#landed-work-reaches-working-agents-landednoticeservice),
[agent-supervisor](../pages/agent-supervisor.md#overlap-notices), [telemetry](../pages/telemetry.md).
