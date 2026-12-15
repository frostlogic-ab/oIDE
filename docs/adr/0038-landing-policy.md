# ADR 0038: Landing policy: what oIDE may publish on its own

- Status: accepted
- Date: 2026-12-01
- Departs from: the build brief, where opening a pull request is always the user's click (Review,
  the Wall tile); builds on ADR 0006 (pull requests through `gh` from main), ADR 0035 (paths that
  always need a person) and ADR 0036 (the verification gate)

## Context
Autopilot takes a card a person approved on a board to a verified pull request without that person.
Its third station is landing. Until now every publication was a click: Open pull request, Push to PR,
Merge. For work that passed the verification gate the Open PR click adds nothing: the pull request is
where CI runs and where teammates and branch protection take over, and PR auto-fix already keeps an
open PR green.

Opening a pull request publishes code, under the user's own GitHub identity, to a remote other people
read. That is not something oIDE may do on a whim, nor something a repository may switch on for the
person who cloned it.

## Decision
oIDE publishes on its own only what this ADR lists, only under its conditions. Everything else stays a
person's click.

### What oIDE may publish on its own
1. **Open the agent's pull request, or push to the one already open** (this ADR). Since the
   [amendment "One choice per project"](#amendment-2026-12-02-one-choice-per-project): a project whose How work
   lands is Pull request (`agents.landing.mode[projectId] = 'pull_request'`); before it, the global
   `agents.landing.openPr: 'never' | 'verified'`, default `never`.
2. **Push a PR fix to the open PR** (PR auto-fix, 2026-11-29): only once the gate reached Verified
   again, or when the gate does not apply (ADR 0036). Unchanged.
3. **Ask the forge to merge a verified pull request** (2026-12-01, [below](#auto-merge-through-the-forge)):
   per project, `agents.landing.autoMerge[projectId]`, off by default. oIDE never merges a pull request itself.
4. **Merge Verified work into main on this machine, and push it** (2026-12-02,
   [below](#local-landing-a-merge-queue-for-verified-work)): per project, now How work lands › Merge into main
   (`agents.landing.mode[projectId] = 'merge_main'`, [amendment](#amendment-2026-12-02-one-choice-per-project));
   "and push" is `agents.landing.localMerge[projectId].push`. The one exception to "oIDE never merges by itself",
   for repositories that land work with oIDE's own Merge rather than a forge.

### Conditions for opening a pull request
`GitService.autoOpenPr(agent)` (`apps/desktop/src/main/services/git.ts`), called by
`VerificationService` only when an agent's verification becomes `verified`. In order:

1. Settings › Agents › "Open pull requests on their own" is on (`verified`). A local setting: nothing
   in a repository (`.oide/config.json`, `.oide/checks.json`) can switch it on.
2. The project is trusted.
3. The agent is a branch agent with its own worktree that exists (never the project folder), it is not
   working, paused or resolving merge conflicts, and its verification is `verified`.
4. The work needs no person (ADR 0035, `HumanPathsService`; a check that cannot answer counts as
   needing one).
5. The worktree still matches the fingerprint it was Verified on (not "Changed since verified"),
   checked again inside the push queue right before anything is committed or pushed. A fingerprint
   that cannot be computed counts as changed.
6. `gh` is installed and signed in, and the project has a git remote (`git.prAvailable`). Otherwise
   nothing happens and nothing is toasted; Settings says why the feature is idle.
7. This verified fingerprint was not handled before (`landing:<agentId>` in `ui_state`, the last 20).

It also stays away from: a PR a person closed or that merged (never reopened), and an agent with a PR
fix in flight (that push is PR auto-fix's, condition 2 above).

### What it does
- No pull request yet: `GitService.openPr`, the path of the button: commit leftovers for the agent,
  push the branch (a moved remote branch is merged, never rebased, never force-pushed), create the PR
  with the agent's `submit_for_review` draft or the project's template, all under `serialPush`.
- A PR already open that lacks some of the work: `GitService.pushToPr`. One that has it all: nothing.
- An info toast "Opened PR #12 for <title> (verified)" with View; the PR carries `openedBy: 'oide'`
  (Review: "Opened by oIDE after verification"; the tile's PR badge tooltip says the same).
- When the agent is linked to a board card: an oIDE comment (author `oide`) with the PR link.

### When it fails
One warning toast with the reason `gh` gave. The fingerprint is recorded before acting, so the same
failure is never tried again on later evaluations. The Open PR button stays.

### Never
A draft pull request for unverified work. A PR for work that is `failed`, `needs-person`, or changed
since it was verified. Anything in an untrusted project. A rebase or a force-push. A token read or
stored: every call is the user's own `gh` from main (ADR 0006).

## Auto-merge through the forge

Amendment, 2026-12-01 (card "Opt-in auto-merge through the forge"). The last click of landing is the
merge.

### Why the forge merges
On a repository with branch protection, GitHub can merge a pull request by itself once its required
checks and reviews pass (auto-merge). Asking GitHub to do that keeps the decision where the team's
rules live: the checks, the reviewers and the merge method the repository requires. **oIDE never merges
a pull request itself**: no local merge of the PR, no `gh pr merge` without `--auto`. It only runs
`gh pr merge <n> --auto --squash|--merge|--rebase --match-head-commit <verified head>` through the user's
own `gh` (ADR 0006); the pin makes GitHub refuse when the branch moved after oIDE checked it.

### The local switch
Settings › Projects › "Ask the forge to merge verified pull requests", per project, on this computer:
`agents.landing.autoMerge[projectId] = { on, method, withoutRequiredChecks }`, all off, method `squash`.
Never read from `.oide/`, a board or anything else in the repository. Trusted projects only. The first
time it goes on for a project, main shows a native confirmation that says exactly when oIDE asks and that
GitHub does the merge.

### When oIDE asks
`GitService.autoMergePr(agent, pr)`, called from the PR watcher's `onPr` after PR auto-fix. Every
condition is required; one that cannot be checked means oIDE does not ask:

1. the switch is on for the project, the project is trusted, the machine is online;
2. the pull request was opened through oIDE for this agent (the Open pull request button or landing;
   `pr-opened:<agentId>` in `ui_state`, or `summary.pr.openedBy`), is open and is not a draft;
3. the agent is idle, its verification is `verified`, and the tree of the PR's head commit
   (`git rev-parse <headSha>^{tree}` in the worktree) is the verified fingerprint: the head is exactly
   the verified work;
4. the work needs no person (ADR 0035; a check that fails counts as needing one);
5. GitHub reports auto-merge off (a gh too old to say counts as "cannot check"), and oIDE did not ask
   for this head before (`automerge:<agentId>` in `ui_state`), and a person did not turn it off for this
   PR in Review.

### The guard
`gh pr merge --auto` into a base branch that requires nothing merges **at once**. Before asking, oIDE
reads the base branch's rules: classic protection (`gh api repos/{owner}/{repo}/branches/<base>/protection`,
needs admin rights; without them `…/branches/<base>` still says whether the branch is protected and
which status checks it requires) and the rulesets that apply to it (`…/rules/branches/<base>`, read
access). It asks
only when one of them shows a required status check or a required approving review. When both show
none, or neither can be read, it does not ask, and Settings says why ("main has no required checks:
GitHub would merge at once."). A second switch, "Merge even without required checks" (off; a native
confirmation every time it goes on), is there for solo repositories. The answer is cached per project
and base for an hour.

### When the work changes
When the PR's head is no longer the verified work (someone pushed, a PR fix is on its way, the gate runs
again, the work now needs a person), or that can no longer be checked (the worktree is gone), and oIDE had
asked for auto-merge on this PR, it runs `gh pr merge <n> --disable-auto` (fail closed; the project's
backoff never holds a turn-off back, a refused one is tried again every 2 minutes at most), and asks
again once the new head is verified. It does not wait for the next lookup when it can tell sooner: the
agent working again or leaving Verified turns it off at once (`GitService.noteSummary`), and a PR oIDE
asked to auto-merge is looked at every minute (like running CI) so a push oIDE did not make is seen
quickly. A check that merely failed this time (git busy, the paths check throwing) changes nothing that
round. When a project loses its trust, or is removed or deleted, every auto-merge oIDE asked for there that
is still on is turned off at once, by
the PR's URL from a neutral folder (nothing in the now untrusted checkout is read or run). Auto-merge a person
turned on themselves is left alone.

### After the merge, and errors
Nothing new after the merge: the PR watcher archives the agent with reason `merged`. gh refusing
(auto-merge not allowed in the repository, a method it does not allow) is one warning toast with gh's
message; that head is never asked for again, and the project backs off (10 min × 2^n, at most 2 h).
Telemetry: `pr_auto_merge { outcome: requested | refused_unprotected | turned_off_stale | error | merged }`
and the setting key `agents.landing.autoMerge`, never repository or branch names.

## Local landing: a merge queue for Verified work

Amendment, 2026-12-02 (card "Local landing: a merge queue for Verified work"). **Decision: approved by the
project's owner, merge and push.** Until now this ADR said oIDE never merges by itself and left "a merge queue
for local merges" out of scope.

### Why an exception
The forge path assumes a pull request: open it, let GitHub merge it under the branch's rules. Some repositories,
oIDE's own among them, land work with oIDE's local **Merge** (`git.mergeLocal`, a `--no-ff` merge into the main
checkout) and a push: main's history is a row of `Merge oide/… (…)` commits. For them the two landing steps above
never fire, and the last click of every card is a person's. Here there are no branch rules to defer to, so the
queue brings its own: the work is checked again **on main merged into it**, and only that exact tree is merged.

### The local switch
Settings › Projects › "Merge Verified work into main on this machine", per project, on this computer:
`agents.landing.localMerge[projectId] = { on, push }`, both off. "And push main" is the second switch. Never read
from `.oide/`, a board or anything else in the repository. Trusted projects only. Main shows a native confirmation
the first time it goes on for a project, and every time "and push" goes on. While it is on for a project, landing
does not also open pull requests there (one landing path per project).

### The queue
`LocalLandingService` (`apps/desktop/src/main/services/local-landing.ts`). Per project, oldest Verified first,
one agent at a time:

1. **Who may enter.** A branch agent in its own worktree, idle (ready for review or done), not paused, not
   resolving conflicts, no PR fix in flight; verification `verified` and the worktree still exactly the verified
   fingerprint; no path that always needs a person (ADR 0035; a check that fails counts as needing one); its board
   card not in a closed column (Won't do); its base is a branch (not a commit).
2. **Main must be safe to merge into.** The main checkout is on the agent's base branch, has no local changes
   (tracked or untracked) and no merge in progress. With push on: the branch has an upstream, is not behind it
   (after the last fetch) and has no unpushed commits of its own (oIDE never publishes a person's commits).
   Otherwise the project's queue holds, and the status bar says why. oIDE's own uncommitted files do not count: its repo artifacts, and
   the settings it saved while they are exactly what it wrote ([amendment 2026-12-09](#amendment-2026-12-09-settings-oide-saved-to-the-main-checkout-do-not-hold-the-queue)).
3. **Keep the branch current.** When main's HEAD is not in the branch, main is merged into the agent's
   worktree (`git merge --no-edit <base>`, never a rebase; leftovers committed first for the agent, as Merge does).
   A conflict aborts that merge, changes nothing, says so in one toast and skips the agent until its work changes.
   This does not depend on "Keep waiting branches current" being on: the queue brings main into the agent it is
   about to land, right before checking it. When that setting is on too, both use the agent's push queue, so
   they never merge into one worktree at once.
4. **Check the merged tree.** The verification gate runs again at once on the merged worktree (its re-verify,
   ADR 0036: only main merged in cleanly keeps the reviewer's pass, so only the checks run). The queue waits for it.
   Failed checks are a normal gate round: the failures go back to the agent (`check-failure`), the queue moves on to
   the next agent, and the agent comes back to the queue once it is Verified again.
5. **Merge.** Only when the gate is Verified on the merged tree, main's HEAD is in the branch and the worktree is
   still that fingerprint (checked again right before the merge, in the same serialised section, and the merge
   takes the branch commit pinned before that check, never the branch name): the Merge button's path
   (`GitService.mergeLocal`, `--no-ff`, `Merge <branch> (<title>)`), without its auto-stash. The agent is archived as merged, as by the button.
6. **Push.** With push on, `git push` of the main checkout's branch, one at a time per project (`serialPush`).
   Never `--force`; a rejected push leaves main ahead of its upstream, so the queue holds (point 2) until a person
   pulls and pushes.

### Undo
The toast after each merge offers **Revert this merge**: `git revert -m 1 <merge>` in the main checkout (a new
commit, never a reset), refused when main has local changes. When that merge was pushed, the revert is pushed too.
Main keeps the last 20 merges it made (`local-landing:merges` in `ui_state`); the renderer can only name one of
those, never a commit.

### Pause
The status bar shows the queue next to Autopilot ("Landing · merging <title> · 2 waiting") with Pause. Pause stops
the next step at once; a step already running (a merge, a push) finishes.

### Never
Work that is `needs-person`, `failed`, changed since it was verified, or whose card is in Won't do. An untrusted
project. A main checkout with local changes or on another branch. A rebase, a reset or a force-push. Pushing commits
oIDE did not make by this queue. Anything while the switch is off.

### Telemetry
`local_landing { outcome: merged | pushed | push_failed | checks_failed | conflicts | failed | reverted }` and the
setting key `agents.landing.localMerge`; never repository, branch or agent names.

## Consequences
- With the setting on, a card goes from approved to an open PR with CI running, with no click.
- With "Merge Verified work into main on this machine" on, a card goes from approved to merged into main (and,
  with "and push", pushed) with no click; the person's levers are the checks the project declares, the gate,
  Pause, and Revert this merge.
- With auto-merge on too, on a protected branch, it goes on to merged without a click once CI and the
  required reviews pass; the person's levers are the branch rules, the gate, and Review's Turn off.
- The person who set up the gate (checks they accepted, a reviewer they switched on) decides what
  Verified means; landing only acts on it. Weak checks mean weak landings.
- Telemetry: `pr_auto_opened { outcome: opened | pushed | failed }` and the setting key
  `agents.landing.openPr`.

## Amendment (2026-12-02): keep waiting branches current with main

### Context
With several agents in parallel, every merge makes the other waiting branches stale. Agents merged
`main` into their branch by hand two or three times before they could land; stale branches meant late
conflicts, PRs branch protection would not merge ("branch is out of date"), and Verified work that no
longer matched what would land.

### Decision
Settings › Agents › **Keep waiting branches current with main** (`agents.landing.keepCurrent`, off by
default, local settings only). After each background fetch round (after its PR poll), and right after a
local Merge, `GitService.keepCurrent()` looks at every live agent once (one round at a time):

- **Who.** A branch agent in a worktree of its own that exists, in a trusted project, waiting: status
  `ready-for-review` or `done` (Ready for review, Verified, or PR open), never working, paused, asking,
  stopped or rate-limited; not resolving conflicts; no PR fix, landing or auto-merge call in flight; its
  gate not checking, reviewing or fixing; its PR not merged or closed; and **nothing uncommitted** in the
  worktree.
- **Against what.** What the branch lands on: `origin/<base>` when it goes through a pull request (one is
  open, or Open pull requests on their own is on), else the local `<base>` the main checkout merges into
  (whichever exists when only one does). Nothing when the branch already contains it.
- **Clean.** `git merge-tree --write-tree` predicts no conflict: `git merge --no-ff` in the worktree
  (message `Merge <target> into <branch>` with the `Oide-Agent` trailer), inside the agent's push queue,
  after checking again that the agent is still waiting, HEAD did not move and nothing is uncommitted.
  Never a rebase, never a push here. Re-verify on its own (ADR 0036 amendment) then runs the checks; the
  reviewer's pass is kept, since only main came in.
- **Pushed only once Verified again.** A branch with an open PR that got main merged in is pushed to it
  when the gate reaches Verified again (`pushKeptCurrent`, with landing's guard: still the verified
  worktree, nothing that needs a person, card not closed). With Open pull requests on their own on,
  landing pushes it. Without the gate, nothing is pushed on its own.
- **Conflict.** Nothing is merged. `AgentSummary.baseConflict` makes the tile say "Conflicts with main"
  and Review offer **Ask to resolve** (`git.askToResolve { source: 'keep-current' }`: the conflicts,
  predicted again, as a `merge-conflicts` message with `keepCurrent: true`). With the verification gate
  on, the gate sends them itself as a gated round (`VerificationService.conflictRound`: state `fixing`
  with `fixing: 'conflicts'`, round 1 of `maxRounds`; the next submit carries the round count on; ending
  the turn without one hands the work over). Not while the account is rate-limited (hard rule 6): then
  it is only offered. The same conflict (same target commit) is offered or sent once.

### Consequences
- Waiting branches stay mergeable without a click; a PR stays "up to date" for branch protection.
- A person's or the agent's uncommitted work is never merged over; such a branch stays behind.
- Telemetry: `branch_kept_current { outcome: merged | conflicts, pr, gated }` and the setting key
  `agents.landing.keepCurrent`, never branch names or files.

## Amendment (2026-12-02): conflicts where both sides only added lines

### Context
With parallel agents, most conflicts in a merge of the default branch are the same kind: both sides
added lines at the same spot (a table row, a list or registry entry, an import, an enum value, a
changelog line). Each one went to **Ask to resolve**, cost a builder turn and then a full gate pass, and
the builder's answer was almost always "kept both sides".

### Decision
- **Where.** Keep waiting branches current (above) and local landing's "merge main into the branch"
  (`GitService.mergeMainIntoBranch`): both merge what the branch lands on into the agent's worktree.
  Never the merge of a branch into main, never a PR's conflicts on the forge.
- **Sort every conflicted hunk.** `mergeKeepingBothSides` (`packages/git/src/keep-both.ts`) runs
  `git merge --no-ff --no-commit`, then for every conflicted file (all three index stages, regular files
  in one mode, no merge driver or `-text` in `.gitattributes`, UTF-8 text ending in a newline, at most
  1 MiB, at most 100 files) runs `git merge-file -p --diff3` on the three blobs. A hunk is **add/add** when
  its merge-base part is empty: relative to the merge base, neither side removed or changed a line there
  and both only inserted lines.
- **Every hunk add/add.** Each is resolved by keeping both sides, the base branch's lines first, then the
  branch's; the blobs are written with `hash-object`, `update-index --cacheinfo` and `checkout-index`
  (smudge and line endings as git does), and the merge is committed with the `Oide-Agent` trailer. Then
  the gate runs as for any change of Verified work: the checks in full, and the reviewer a resolution
  review of the kept hunks (ADR 0036 amendment, `resolvedBaseMerge`) when its last verdict passed, else a
  full review. A failing check goes back to the builder as a normal round.
- **Any other hunk** (or a file added on both sides, deleted, renamed, binary, a submodule, a hook that
  refuses the commit): `git merge --abort`, nothing is resolved, and Ask to resolve (or the gated
  conflicts round) runs as before.
- **Switch.** Settings › Projects › Resolve conflicts where both sides only added lines
  (`agents.landing.keepBoth[projectId]`), local, on by default.
- **Review.** `AgentSummary.keptBoth` → "Resolved by oIDE: kept both sides in N files" with the hunks.
- **Insight.** Every conflict oIDE meets (kept both or not, and a local Merge's) notes its files locally;
  Usage › Flow lists the files that conflicted most often over the last 30 days ("Conflict hotspots").

### Consequences
- The common conflict costs no agent turn; the checks still decide whether keeping both was right (two
  rows with the same id, a duplicated import), and a failure is an ordinary round.
- Order is deterministic: main's lines, then the branch's. Ordering rules of a file (a sorted list) are
  left to the checks and linters.
- Telemetry: `merge_conflict_auto { outcome: resolved | needs_agent, hunks }`; never file names.

## Amendment (2026-12-02): one choice per project

Card "Choose how a project lands work: Pull request or Merge into main".

### Context
Landing had three switches in two places: "Open pull requests on their own" (`agents.landing.openPr`, global,
Settings › Agents), "Ask the forge to merge verified pull requests" (per project) and the local merge queue
(`agents.landing.localMerge[projectId].on`, per project). A person had to know which fit their repository and
combine them, while a repository lands work one way: through pull requests, or straight into main.

### Decision
Settings › Projects › **How work lands**, per trusted project, one of three (`agents.landing.mode[projectId]`,
`manual` for every project not listed; `landingModeOf` in `@oide/protocol`):

- **Manual** (default): nothing lands without a click.
- **Pull request**: when work is Verified, oIDE opens or updates its pull request (`GitService.autoOpenPr`,
  [conditions above](#conditions-for-opening-a-pull-request), condition 1 now being this mode). "Ask the forge
  to merge verified pull requests", its merge method, its guard for unprotected branches and Hold while main is
  red stay, under this option.
- **Merge into main**: no pull request. The [local merge queue](#local-landing-a-merge-queue-for-verified-work)
  merges Verified work into main once the checks pass on main merged in, and pushes ("And push main",
  `agents.landing.localMerge[projectId].push`, on when the mode is chosen, under it).

One value per project, so the two paths can never both be on. The code paths are unchanged
(`autoOpenPr`, `autoMergePr`, `LocalLandingService`); only the setting that drives them changed. Forge
auto-merge applies while its switch is on and the mode is not Merge into main (`forgeAutoMergeOn`).

**Local only.** Kept in oIDE's settings by project id; never read from `.oide/`, a board or anything in the
repository. Main (`settings.update`) refuses any mode but Manual for a project that is not trusted (or not
open), refuses Merge into main for a project without declared checks ("Declare checks first: oIDE merges only
after they pass."), asks a native confirmation the first time Merge into main is chosen for a project ("oIDE
will merge Verified work into main and push it, with no pull request"), asks every time "And push main" goes on
later, and refuses the old switches (`openPr: 'verified'`, `localMerge.*.on: true`) so nothing gets around this.

### Conditions for Merge into main
In addition to the queue's own (who may enter, a safe main checkout, main merged into the branch, the gate
again on the merged tree, the pinned commit):

1. **"Checks pass" means the project's own checks.** The project declares checks and they are accepted on this
   computer; they run, by oIDE, on the merged tree. Without them the queue holds (`no_checks`); the option is
   disabled in Settings.
2. **Never** for `needs-person`, failed or changed-since-verified work, a card in Won't do, an untrusted
   project, or a main checkout with local changes.
3. **Push** under `serialPush`; never a force-push, never a rebase.
4. **After each merge** a toast with Revert this merge (a revert commit, never a reset).
5. **A refused push** (a protected branch, no rights) stops the queue for that project (`push_refused`), says so
   once with git's reason, and suggests Pull request. It goes on once main is no longer ahead of its upstream
   (a person pushed) or "And push main" is off.

### Migration
Once, at startup, for the projects open then (`migrateLandingModes`): a project with the local merge queue on
starts on Merge into main (its "and push" kept as it was); one without it, while the global switch was on,
starts on Pull request; every other project on Manual. The old switches are turned off in the same save, so a
project opened later starts on Manual and running it again changes nothing. A forge auto-merge switch left on
under Manual keeps asking for the pull requests a person opens, as before; Settings shows it there so it can be
turned off. No project changes behaviour on upgrade, except that a project on Merge into main without accepted
checks now holds instead of merging on a gate that ran no checks.

### Consequences
- One decision per project, in one place; the Autopilot readiness checklist and Review's summary panel say
  which ("Will land as a pull request", "Will merge into main once checks pass").
- Telemetry: `landing_mode_changed { mode: manual | pull_request | merge_main }` and the setting key
  `agents.landing.mode`; never repository, branch or project names.

## Amendment (2026-12-09): work that lands on its own never waits on conflicts

### Context
A card's work could be Verified, under Autopilot, in a project whose work lands on its own (Merge into main, or Pull
request with the forge's auto-merge), and still wait on a person once main moved and the branch conflicted. Keep
branches current (off by default) was the only thing that looked at a waiting branch before landing tried it; local
landing sent conflicts only for agents Autopilot started (not for one a person started from a card on an Autopilot
board); a send the gate refused (a rate limit, the gate busy, a stale "Resolving merge conflicts" mark) was never tried
again for the same main head; and in Pull request mode the conflicts reached the agent only once GitHub marked the PR
`conflicting` and PR auto-fix was on.

### Decision
- **One rule** (`landsOnItsOwn` in `apps/desktop/src/main/services/git.ts`, used by keep-current, local landing and the
  gate-failed retry): the project's How work lands is Merge into main, or Pull request with auto-merge on
  (`agents.landing.mode`, `forgeAutoMergeOn`), **and** the agent is an Autopilot agent or is linked to a card on a board
  with Autopilot on (`GitService.onAutopilotBoard`, wired in core from the board index and Autopilot). For such an
  agent a conflict with what it lands on always goes to the agent as a gated round
  (`VerificationService.conflictRound` with Ask to resolve › keep-current), whatever Keep branches current says.
- **Probe every round.** The keep-current round (after each background fetch round and after each local merge) runs for
  these agents with the setting off too: is the branch behind, then `git merge-tree`. A clean merge is still made only
  with Keep branches current on (`keepBranchCurrent` answers `behind` otherwise); both sides only adding lines is kept
  both as before. A conflict sets "Conflicts with main" and is sent.
- **Retry a held send.** `VerificationService.conflictRoundWhy` says why a send was refused (`BaseConflictHeldReason`:
  `rate_limit`, `budget`, `gate`, `busy`, `status`, `conflict_mark`, `resume_blocked`, `send_failed`; `off` when the gate
  does not apply). The reason is kept on the conflict (`AgentBaseConflict.held { reason, tries, gaveUp?, since }`) and,
  when it clears on its own (all but `budget` and `resume_blocked`), the next round tries the same commit again, at most
  `maxRounds` times; then oIDE stops and says so once. Rounds follow the fetch cadence, never a loop (hard rule 6). Over
  budget stays held for the person, as before.
- **Pull request mode.** An open PR whose branch `merge-tree` shows conflicting with `origin/<base>` is sent at once,
  without waiting for GitHub's `mergeable`. The send marks the PR head as handled for PR auto-fix (`conflicts:<head>`),
  and a head PR auto-fix already sent is not sent again by the round: never twice.
- Review's "Conflicts with main" note and the Wall tile's badge say why a send is held (`baseConflictHeldLine`); a
  warning is said when it is first held on a commit and when oIDE stops trying.

### Consequences
- Manual projects, Pull request without auto-merge, and agents on no Autopilot board behave as before: nothing is probed
  with Keep branches current off, and conflicts wait for Ask to resolve.
- Telemetry: `branch_kept_current` gains `outcome: conflicts_sent | conflicts_held` with a `reason` enum (the held
  reasons plus `gave_up`); `conflicts` now means offered to a person.

## Amendment (2026-12-09): settings oIDE saved to the main checkout do not hold the queue

### Context
Settings › Design rules ("use for the whole project"), Paths that always need a person, Permissions and Techniques
save to the project's `.oide/config.json`, `permissions.json` and `techniques.json` in the main checkout, the files
a team shares through git. Nobody commits them at once, so the main checkout had a modified tracked file, step 2
("main must be safe to merge into") said `main_dirty`, and the whole project's queue held: 27 Verified cards sat in
Ready for review behind one design-rules click. It was the same failure the repo board caused (fixed 2026-12-06 by
exempting `.oide/artifacts/`), with a settings file.

### Decision
- **oIDE remembers what it wrote.** Every write oIDE makes to those three files goes through
  `OideFilesWritten.write` (`packages/store/src/oide-files-written.ts`; `SettingsService` uses it for
  `saveProjectConfig`, `saveProjectPermissions`, `saveTechnique` and `deleteTechnique`), which records the
  sha-256 of the exact bytes written, per project folder, in oIDE's own database (`ui_state`,
  `oide-files:written:<hash of the folder>`). A rewrite replaces the record.
- **Step 2 treats them as oIDE's own** while they are exactly what it wrote: an unstaged modification or an
  untracked file whose path is one of the three and whose working-tree content hashes to the record does not count
  as `main_dirty`. A person's edit, or a hand edit after oIDE's write, changes the hash, so it holds (fail closed).
  A staged change, a deletion or a rename is never exempt. `.oide/checks.json` (and `extensions.json`) is never
  recorded: a changed checks list always holds, whoever wrote it.
- **The merge never overwrites them.** Merging runs without auto-stash, so git refuses a branch that changes one of
  those files ("local changes would be overwritten"); nothing is merged. That agent alone is skipped with one warning, "<title> changes .oide/config.json, which has settings oIDE saved and
  nobody committed yet. Commit them, then it lands.", and the queue moves on to the next one. The skip is keyed on
  the agent's verified work **and** the local state of those files (`GitService.mainFilesState`: their status and
  content): once a person commits (or discards, or edits) them the agent is tried again at once and lands, or takes
  the conflict path; other work landing meanwhile changes neither, so the warning is not repeated.
- Settings says it under each of those controls: "Saved to .oide/<file> in the project folder. Commit it to share
  it with the team."

### Consequences
- A person changing a setting in oIDE no longer stops the factory; the change stays uncommitted, the person's to
  commit (the queue never commits, stashes or resets it).
- Telemetry: `local_landing { outcome: blocked_uncommitted }` counts merges git refused over files oIDE left
  uncommitted; never file names.

## Amendment (2026-12-09): holds oIDE can clear safely, it clears

### Context
Two reasons work stopped landing needed nobody's judgement, yet waited for a click or a restart. With "And push
main", CI or a release PR pushed to `origin/main`: the main checkout was clean and only behind, step 1 said
`main_behind`, and the queue held until a person ran Sync › Pull (a `pull --ff-only`). And an agent skipped after a
merge git refused for a reason that clears (an `index.lock`, a Windows `EBUSY`) or a gate that did not start again
with main merged in stayed skipped until its verified fingerprint changed, which nothing changed: the card waited
for an app restart.

### Decision
- **Fast-forward a main that is only behind.** When step 1 would say `main_behind` and nothing else holds (clean by
  the same rule, oIDE's own files included; on the base branch; no merge in progress; not ahead, so not diverged),
  the queue fast-forwards the main checkout to the upstream sha it looked at (`git merge --ff-only <sha>`, checked
  again under the project's push lock; no fetch), then looks again. At most once per upstream sha, never in a loop.
  Info toast: "Pulled origin/main into main (fast-forward) so Verified work can land." Diverged, dirty or mid-merge
  keeps holding as before; with push off `main_behind` never holds.
- **Retry work skipped for a reason that clears.** A merge of main into the branch that failed with an error rather
  than conflicts, a merge into main git refused without conflicts, or a gate that did not start (or stepped aside)
  with main merged in is tried again once main's HEAD moves or after 15 minutes, at most 3 tries per (agent,
  fingerprint), the first included. Failed tries are logged, not told; the last is told once: "oIDE tried 3 times to
  land <title> and stopped: <last error>. Merge it from Review." Conflicts keep the 2026-12-09 rule above; Needs a
  person and Won't do stay skipped until the work changes.

### Consequences
- A release PR or a lock file no longer stops the factory until someone notices. A fast-forward never makes a
  commit and never touches a checkout with anything of a person's in it.
- The person hears about a transient failure later (after the third try, up to about 30 minutes) instead of at once.
- The retry count lives in memory: a restart starts it again (as the skip list always did).
- Telemetry: `local_landing { outcome: fast_forwarded | retried }`.

## Amendment (2026-12-10): landing does not go through the project folder

### Context
Local landing merged Verified work with `git merge --no-ff` inside the project folder, then pushed that checkout's
branch. The person's own working copy sat on the landing path, and anything in it stopped the whole project's queue:
`main_dirty`, `main_not_base`, `main_behind`, `main_ahead`. Four amendments so far carved out special cases (repo
artifacts, settings oIDE wrote, a fast-forward when behind, retries). Yet the queue already makes sure the target's
tip is in the branch before it merges (step 3), so the `--no-ff` merge's tree is the branch's own tree, the tree the
gate verified: the commit can be made with no checkout at all.

### Decision
- **The landing target.** With "And push main": `<remote>/<base>` as last fetched (`branch.<base>.remote`, else
  `origin`); none: `no_upstream`. Without: the local `refs/heads/<base>`. Merging main into the branch (step 3) and
  Keep branches current for these projects use this target, not the project folder's HEAD.
- **The merge commit is built with git.** Under the agent's push queue: leftovers committed, the branch commit pinned,
  the last check, the target an ancestor of the pinned commit, then `git commit-tree <pinned>^{tree} -p <target> -p
  <pinned>` with the message Merge writes (`Merge <branch> (<title>)`), so main's history looks as before. The new
  commit's tree and parents are read back (fail closed).
- **The target advances as a fast-forward only.** Push on: `git push <remote> <sha>:refs/heads/<base>`, never forced.
  Rejected as non-fast-forward: the remote moved; that branch is fetched and it is main moving (merged into the branch,
  checked again, then it lands), not `push_refused`. Any other refusal is `push_refused`: nothing landed, the queue
  holds until the remote's branch moves, push is turned off, or a person resumes landing. Push off: the checkout of
  `<base>` (the project folder or any worktree) is fast-forwarded; checked out nowhere, `git update-ref` with the old
  value (compare-and-swap).
- **The project folder follows, best effort.** On `<base>`, with no merge, rebase, revert or cherry-pick in progress:
  `git merge --ff-only <sha>`. Git refuses when that would overwrite a local change or local main has commits of its
  own; oIDE then leaves the checkout exactly as it was (never a stash, reset, rebase or commit of a person's files).
  Push on, refused: no hold, the status says once that the project folder is behind. Push off, refused over local
  changes to files the work changes: only that agent is skipped (`blocked_uncommitted`); the queue moves on.
- **Holds that remain:** `no_checks`, `no_upstream`, `push_refused`, Pause, and with push off `main_dirty` only while
  an operation is in progress in the checkout where `<base>` is checked out (`main_not_base` only when `<base>` does
  not exist locally). Gone: `main_dirty` for local changes, `main_not_base` for another branch, `main_behind`,
  `main_ahead`, and the carve-outs for oIDE's own files; the fast-forward of a main only behind (amendment of
  2026-12-09) is replaced by the checkout following.
- **Revert this merge** is built the same way (git 2.40+: `git merge-tree --write-tree --merge-base=<merge> <tip>
  <merge>^1`, then `commit-tree` on the target, advanced and followed as above). Older git or records: the revert in
  the project folder as before.
- The person's **Merge** button in Review does not change: it merges into the checkout they look at, with auto-stash.
- Landed notices hear of the target ref's move (`origin/main` or `main`), with no merge in any checkout.

### Consequences
- A person can work in the project folder (edit, switch branches, commit) while the factory lands work: nothing
  they do there holds the queue, and nothing of theirs is ever pushed.
- The project folder may lag behind `origin/<base>`; it is said once and the person pulls when ready.
- A refused push no longer leaves an unpushed merge in the project folder: nothing lands, so there is nothing to
  revert.
- Telemetry: `local_landing { outcome: checkout_followed | checkout_behind | remote_moved }`; `fast_forwarded` removed.

## Amendment (2026-12-11): Batches

### Context
The queue lands one agent at a time, and each landing pays a full run of the project's checks: main is merged into the
branch, the gate's checks run, main moves, and the next agent in line starts over. Throughput is one landing per checks
run however many Verified changes wait. Merge queues at scale check several changes together once. Since the amendment
of 2026-12-10 the queue builds its merge commits with git and no checkout, so a chain of them costs nothing to build.

### Decision
- **The setting.** Settings › Projects › How work lands › Merge into main › "Check up to N Verified changes together"
  (`agents.landing.batch[projectId]`, 1 to 10, default 4). 1 is one at a time, as before. Local only, never read from
  the repository. It needs no confirmation of its own: it changes how the checks run, not what may land.
- **Who is in a batch.** With two or more candidates under the queue's own rules, oldest first, up to N. Never a fixer
  of a failing main (it lands alone and first), nor work that already failed in a batch, or was left out of one, with
  the same fingerprint. With one candidate, or a git older than 2.38, the one-at-a-time path runs unchanged.
- **The chain.** On the landing target's tip T0, each member's pinned branch commit is merged onto the one before with
  `git merge-tree --write-tree` and committed with `git commit-tree` (parents: the commit before, then the branch), with
  the message and author a queue merge has. One that conflicts is left out and goes one at a time later, where its
  conflicts reach the agent as before. No ref moves and nothing is checked out in any agent's worktree.
- **One check, on the last commit**, in a landing worktree of oIDE's own (`<userData>/landing-checks/<projectId>`), kept
  between batches so its dependencies stay warm. The rules of the gate's and the base's runs apply: trusted projects,
  the accepted list from the main checkout, the machine's capacity, and load symptoms or a missing dependency are no
  answer rather than a pass.
- **It passes:** every member is looked at again (still its verified fingerprint and pinned commit, needs no person, its
  card not closed) and the target must still be T0. Then the target advances once, to the last commit: one push, or one
  fast-forward. Each member is archived with its own merge commit, record and toast, so Revert this merge works for each.
- **It fails, or gives no answer:** nothing lands, and each member goes one at a time until its work changes. The change
  that broke the batch is found by its own gate round; a failure that only two changes together cause shows on the
  second one, once the first landed. The batch is not bisected.
- **While it runs**, the members are landing: Keep branches current, PR auto-fix and conflict rounds leave them alone. A
  member that stops being eligible, or a target that moves, stops the check at once, and the next pass builds a new
  batch. Pause lets the check finish and advances nothing until Resume.

### What Verified means for a batch
- The project's checks passed **on the tree main ends at**. The merge commits in between are not checked one by one:
  main's history has commits on which nobody ran the checks (a bisect may stop on one that fails).
- Each agent's reviewer verdict stands: since the reviewer looked, only main and other Verified work came in, with no
  conflict, as when the gate verifies again with only main merged in (ADR 0036).
- A person's **Revert this merge** of one member builds a tree nobody checked, as it already did.

### Consequences
- N waiting changes cost one run of the checks instead of N when they work together, and N + 1 when they do not.
- A project that merges into main keeps one more worktree on disk, with its dependencies, until it leaves that mode (or
  the setting is 1). One left by a quit is deleted at the next start.
- Telemetry: `local_landing_batch { outcome: landed | failed | abandoned | remote_moved, size, check_ms }`, bucketed.

## Amendment (2026-12-15): Keep branches current leaves clean merges to the merge queue

### Context
Measured over 77 landings (2026-12-12 to 12-15): 81% of the time from Verified to merged was `checking`, and the Test
check is ~95% of each run. With Keep waiting branches current on, every landing merged main into every waiting
Verified branch and re-verified each one; when a branch's turn came, main had moved again, so the merge queue merged
main in and checked once more. Only that last run counted.

### Decision
In a project whose How work lands is Merge into main, for a branch with no open pull request, Keep branches current
only probes (as it already did for work that lands on its own with the setting off): behind, then `merge-tree`; a
conflict goes to the agent at once, a clean merge is left to the merge queue (no merge, no re-verify). Pull request and
Manual projects, and a branch with an open PR, merge and re-verify as before.

### Consequences
- Each landing of work that was Verified before main moved costs about one run of the checks.
- The branch shows behind main until it lands; the merge queue's merge is the one that lands.
- Telemetry: `branch_kept_current { outcome: 'left_for_landing' }`, once per commit of main.
