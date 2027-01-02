# Git worktrees (`packages/git`)

Typed wrapper over the system `git` (and optionally `gh`) that backs Source control, Review, the
tile diff counts and the Files history. Source: [../raw/build-brief.md](../raw/build-brief.md),
"Projects and git worktrees" and "Project scope and Source control". Related:
[storage.md](storage.md) (where agents and their worktree paths are recorded),
security (trust and bypass rules; `security.md` once written), [architecture.md](architecture.md).

## Runner (`git.ts`)

- `new Git({ cwd, gitBinary?, timeoutMs?, env? })`; `run(args, { okExitCodes, input, env, timeoutMs })`,
  `out()`, `test()`, `revParse()`, `currentBranch()`, `branchExists()`, `at(cwd)`.
- `input` is written to git's stdin with an error listener attached: git may exit before reading it
  (`check-ignore --stdin` outside a checkout), and the resulting `EPIPE` is ignored, since the exit
  code already reports the outcome. Without the listener it was an uncaught exception.
- Always `execFile` with an argument array, never a shell. Every call gets `-c core.quotepath=false
  -c color.ui=false`, plus `-c core.longpaths=true` on Windows.
- Env: the user's environment unchanged (their credential helper, SSH agent, config) plus
  `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, empty `GIT_ASKPASS`/`SSH_ASKPASS`, and English
  messages. git never waits for a human.
- Failures reject with `GitError { args, exitCode, stderr, stdout, timedOut }`. No git at all (it could not be
  started, or macOS's placeholder `/usr/bin/git` answered) is its subclass `GitNotFoundError`; `isRepo()` throws
  that one and is false for every other failure. `adoptInstalledGit()` (`bin.ts`) finds a git installed since
  oIDE started ([new-project](new-project.md#without-git)); Settings › Diagnostics and setup look for git and gh the
  same way ([reliability](reliability.md#startup-diagnostics)).
- Functions accept `Repo = string | Git`.
- `stream(args, { onStdout, signal, okExitCodes, cwd, env })` spawns the same hardened git (same
  binary, env, config overrides and diff flags) and streams stdout without a size cap; aborting the
  signal ends git and everything it started (`taskkill /T` on Windows, where `git.exe` is a launcher; elsewhere
  git leads its own process group, which gets SIGTERM, then SIGKILL after 3 s). Once an aborted git has ended,
  oIDE waits at most 1 s more for pipes a helper still holds. Used by `cloneRepo` (its `git-remote-http` would
  otherwise keep a cancelled clone waiting for the server) and Files › Search (`git grep -l`, see
  [screen-files](screen-files.md#search)).
- `runShellCommand(cwd, command, { onOutput, signal, timeoutMs })` runs a user command line (the
  `.oide/setup` command) through the platform shell explicitly (`cmd.exe /d /s /c`, `/bin/sh -c`).
  **The caller checks workspace trust**; untrusted projects must not reach it.

## Worktrees (`worktrees.ts`)

`new WorktreeManager({ appDataDir, location?: 'app-data' | 'sibling', gitBinary?, timeoutMs?, sleep?, deleteTree? })`: `deleteTree(path, { retries, delayMs })` replaces the in-process `removeTree` (the app's runs in a helper process: [How a worktree is deleted](#how-a-worktree-is-deleted)).

| Method | What it does |
| --- | --- |
| `create({ projectPath, projectId, agentSlug, base, location?, avoidBranches? })` | `git worktree add -b oide/<slug> <path> <base>`. `base`: `'main'` (default branch: `origin/HEAD`, else `main`, `master`, `init.defaultBranch`; local if present, else `origin/<name>`), `'current'` (main checkout's branch, or HEAD sha when detached) or any ref. Slug is `slugify()`d and made unique (`-2`, `-3`) against branches, folders, registered worktrees and `avoidBranches` (every branch name an agent of the project had, `store.agents.usedBranches`: a deleted branch's merged PR is still found by its name, so a reused name handed a new agent that old PR and archived it, 2026-12-03). Returns `{ path, branch, slug, baseRef, baseSha }`; store `baseRef` for later diffs. Refuses repos without commits and unsafe project ids. |
| `root(projectId, projectPath, location)` | `<app-data>/worktrees/<project-id>` or `<repo>/../<repo>.worktrees` |
| `list(projectPath)` | `git worktree list --porcelain -z` → `WorktreeEntry[]` (first is the main checkout) |
| `remove(projectPath, path, { force, deleteBranch, retries=5, delayMs=300 })` | Without `force`, the checks `git worktree remove` makes first: a locked worktree, or one with modified or untracked files (`git status --porcelain --ignore-submodules=none`; ignored files such as `node_modules` do not count), is refused with a `GitError` and left untouched. Then oIDE deletes the folder itself with the injected `deleteTree`, else `removeTree` (`fs.rm`, never following junctions; the whole tree retried `retries` times, linear `delayMs`, on `EBUSY`/`EPERM`/`ENOTEMPTY`; a walk-and-unlink fallback when `fs.rm` silently left a non-ASCII path), unlocks a locked worktree when forced, and runs `git worktree prune`. Not `git worktree remove`: see below. Refuses the main checkout. `isLockError(err)` tells a held file (`EBUSY`, "being used by another process") from the rest. |
| `recycle(projectPath, path, { branch? })` | Empties a finished agent's worktree for the next one: `git checkout --detach --force <default branch>`, `git clean -ffd`, the ignored files of `AGENT_LOCAL_PATHS` deleted, then its branch (also when a step after the checkout fails). Refuses the main checkout, a locked worktree, one mid-rebase, `am` or bisect, one with `skip-worktree` / `assume-unchanged` files, and one `git status` still calls changed afterwards (a submodule at another commit: neither step puts one back). See [Warm worktrees](#warm-worktrees) |
| `adopt({ …create's options, path })` | Puts a new agent's branch in a recycled worktree, with `create`'s base and unique-slug rules: `checkout --detach --force <base sha>`, `clean -ffd`, the same `git status` check, then `git switch -c oide/<slug> <base>`. `WorktreeInUseError` when a branch is checked out there |
| `restore({ projectPath, projectId, branch, location?, path?, avoid? })` | Unarchive of an agent whose folder was cleaned up while its branch was kept: `git worktree add <path> oide/<slug>`, at the branch's tip (not detached). `path` (the old one) when nothing is there, git lists no worktree there and `avoid(path)` (another agent's recorded worktree, the warm pool's) says no; else `root/<slug>` with `create`'s unique-name rules (`-2`, `-3`). Prunes a stale entry that still holds the branch first. With `onlyPath` (Unarchive: the agent CLI finds its session only in the old folder) a taken `path` throws `WorktreePathTakenError` instead of a fresh name, with `reason: 'leftover'` when only a folder git knows nothing of and nobody claims is there (files a cleanup could not delete), else `'taken'`. Throws `BranchGoneError` when the branch no longer exists, and refuses a non-`oide/` branch and one checked out in another worktree. Returns `{ path, branch }`. See [agent-supervisor](agent-supervisor.md) (archive and unarchive) |
| `prune(projectPath)` | `git worktree prune -v` (the start-up cleanup, in the background after the window opens; see [Start-up cleanup](#start-up-cleanup)) |
| `orphans(projectPath, projectId, knownPaths)` | Worktrees under our two roots that no known agent owns, plus leftover folders git no longer lists (`registered: false`) |
| `runSetup(path, command, opts)` | Streams the setup command's output. The agents service passes `.oide/setup`, or without one the lockfile install line ([agent-supervisor › Setup](agent-supervisor.md)) |
| `aheadBehind(cwd, branch, base)` | `rev-list --left-right --count base...branch` |
| `info({ projectId, path, branch, baseRef, agentId? })` | A protocol `WorktreeInfo` (ahead/behind, `DiffStat`, changed files, `unpushed`/`uncommitted` from `pushState`; `orphaned` when the folder is gone) |
| `pushState(cwd, branch)` | What Push to PR would send: `unpushed` = commits on HEAD that the branch's own remote branch lacks (upstream when it carries the branch name, else `origin/<branch>`; absent if never pushed), `uncommitted` = `git status` entries |

### How a worktree is deleted

Not in Electron's main process ([ADR 0045](../../adr/0045-worktree-folders-are-deleted-in-a-helper-process.md)). A recursive delete of a worktree with a full
`node_modules` sends tens of thousands of `unlink` / `rmdir` / `lstat` calls through libuv's thread
pool (4 threads, shared by everything in the process; `worker_threads` too). In main, every other
file read waited behind them: no artifact preview opened until the delete finished. Measured in plain
Node with a 45,000-file tree, a preview-sized `readFile` took 4.3 to 7.6 s in the same process, and
under 11 ms with the delete in a helper process.

`TreeDeleter` (`apps/desktop/src/main/reliability/tree-deleter.ts`) is the `deleteTree` the app gives
`WorktreeManager`, the cleanup queue (`deleteInPlace`, one try per round) and base checks:

1. **Move into the trash.** It renames the folder into `<userData>/worktree-trash/<name>~<id>`. On the
   same volume that is instant, so the worktree path is gone at once and `remove` goes on to
   `git worktree prune` and the branch delete. Removing an agent no longer waits for the delete.
2. **Delete in the helper.** The trash folder is deleted in the background by the folder-delete helper:
   one Electron `utilityProcess` (`out/main/tree-delete.js`, built from
   `packages/git/src/tree-delete-worker.ts`, only `node:` imports and `remove-tree.ts`). It starts on
   the first delete and stops after 60 s without work. It runs the same `removeTree`: `plainFs` (no
   asar), junctions removed without being followed, long paths, whole-tree retries, and the non-ASCII
   fallback.
3. **Rename failed** (another drive with `sibling` worktrees, a program with its current directory in
   the folder, the folder already gone): the folder is deleted in place in the helper, and `remove`
   waits for it. Errors come back with their errno `code`, so `isLockError` and
   `isRetryableDeleteError` work as before: a held folder lands in `pending-cleanup.json` with its
   holders named (below).
4. **Failures.** A trash folder that cannot be deleted is queued in `pending-cleanup.json` (no
   "Finished removing" notice when it goes: its worktree was already gone). If the helper exits
   mid-delete (a crash, a kill), the delete rejects with code `EOIDEHELPEREXIT` instead of hanging,
   and the cleanup queue retries the folder (any error queues it: a lock or denial as `locked` / `denied`,
   anything else as `other`). A trash folder left by a quit or a helper exit is deleted by `sweepTrash`, at start
   and on every cleanup tick (every 5 minutes), skipping queued ones and ones being deleted already.
5. **Never lost.** Every path that decides to delete a worktree stamps the agent's cleanup key
   (`wtcleanup:<agentId>`, [below](#clean-up-worktrees-every-archived-agent)) *before* the delete starts and clears
   it only once the folder is gone: Merge, landing, a merged PR, Clean up worktrees, and the deletes the archive
   decides itself (`decided: true`: reviewer and retrieval agents, an artifact agent whose artifact went, Discard
   with its folder; `AgentsService.archiveAgent` and `GitService.deleteDecided`). When `Supervisor.archive` cannot
   remove the folder the agent is archived anyway with `worktreeRemoved: false` and the key stays, so the
   archived-agent sweep tries again. A sweep that finds a key whose agent is still live and not yet archived (its
   archive is still killing the process or deleting the folder) leaves the key alone for that archive; Unarchive
   drops the key of an agent put back on the Wall, and a failed archive (the agent stays) drops its decided key. A
   decided key never outlives the choice it stood for: an archive that keeps the folder (Discard with "Keep the
   folder", Archive by hand) drops one an earlier archive left (`dropDecided`), and right after `agents.restore()`, before
   anything can archive an agent, core drops the key of every agent restored on the Wall, not archived (an archive a
   quit or a crash cut short; `GitService.dropStaleCleanupKeys`), so it can never touch a key of an archive started
   after it. The start-up sweep itself runs later, in the background.
   `AgentsService.deleteWorktreeFolder` queues the folder in
   `pending-cleanup.json` for *any* error that leaves it on disk inside the project's worktree roots (`lastError:
   'other'` for one that is no lock or denial: a git timeout, `worktree prune` failing), instead of throwing; the
   holder report stays for lock errors. A folder outside the roots still throws.

Without a helper (plain-Node tests, web mode) the delete runs in-process, in place, as before. Debug
log lines: `tree delete (helper process)` / `(main process)` with the time it took, and `slow artifact
preview read` for a preview request that took 100 ms or more.

### Warm worktrees

A new worktree has no `node_modules` or `.venv`, so every agent's setup used to start from nothing. Where oIDE would
delete a finished builder's worktree, `WorktreePool` (`apps/desktop/src/main/services/worktree-pool.ts`) keeps it,
emptied, for the project's next builder: the setup then only updates what is there.

- **In** (`put`, from the agents' `WorktreeProvider.remove`): an agent archived as merged, or discarded with nothing
  uncommitted, while the project has fewer ready worktrees than its limit. It happens when the worktree would be
  deleted, so **Settings › Agents › Clean up worktrees** still decides when. Right away: at once. After 7 days (the
  default): at the first start of oIDE seven days or more after the merge (`sweepArchived` runs at start only; Unarchive
  can resume the agent until then), so the pool fills at most once per start and most new agents still install from
  nothing. Never: not for merged agents. Agents archived as done or by hand are
  [cleaned up](#clean-up-worktrees-every-archived-agent) too, but never go to the pool: their folder is deleted. Under the agent's
  push queue (`GitService.afterPushes`): `WorktreeManager.recycle`. Anything else, and anything that fails, is deleted
  [as before](#how-a-worktree-is-deleted).
- **Never in**: an agent whose setup failed or was cut short (`ui_state` `worktreeSetup:<agentId>`), a reviewer, an
  artifact or retrieval agent (`markThrowaway`, kept in the same note, so it outlives a restart), an agent in the project folder, a folder outside the project's current worktree folder.
  oIDE's own check worktrees (base checks, landing, gate batches) are not made through the agents' provider at all.
  "Delete permanently" always deletes.
- **Out** (`take`, from `WorktreeProvider.create`): the oldest one, for a builder of a trusted project.
  `WorktreeManager.adopt`; the agent's `worktreePath` is that folder, whatever its name. The setup always runs
  ([agent-supervisor › Setup](agent-supervisor.md)). When git refuses, the agent gets a fresh worktree and the ready
  one is deleted. The same when its setup fails there (`reject`): a program the agent before left running can hold a
  file in `node_modules`, which the emptying does not touch, or an install can be broken. The agent moves to a fresh
  worktree and its setup runs there once; only a failure there ends the launch. One in which a person checked a branch out is left alone and shows as a leftover.
- **Limit**: Settings › Projects › **Keep up to N ready worktrees** (`agents.worktrees.pool[projectId]`, 0 to 8,
  default 2, 0 is off; `worktreePoolOf`). Lowering it, untrusting or removing the project, or moving the worktree
  location deletes the extra ones, oldest first (`trim`, `removeProject`), through the folder-delete helper.
- **State**: `ui_state` key `worktreePool`: project, path, when, and the setup key it was installed for
  (`setupKeyAt`, `default-setup.ts`: the setup command and a hash of the lockfiles committed at that commit, read with
  `git ls-tree`, so line endings never matter). It survives a restart; at start, entries whose folder is gone are
  dropped, an interrupted delete is finished and an interrupted preparation (`preparing`) is deleted. `orphans` callers and the leftovers list leave these folders out (the list counts
  them: "2 ready for the next agents").
- **One owner**: the archived agent forgets the path (`remove` answers `'recycled'`, the summary and the
  `worktree_path` column are cleared), so nothing reads or deletes the next agent's folder through it. It shows
  "worktree deleted" and cannot be resumed, as before.

**Safety: ignored files carry over from one builder to the next.** That is the point, and it means a build output or
cache an agent left in an ignored folder is there for the next one; a project whose checks trust such files should
clean them in its `.oide/setup`. What belongs to the agent itself does not carry over: ignored files in `.claude`
(`settings.local.json` holds the permissions a person allowed that agent), `.codex`, `.gemini`, `.agents` and `.oide`
(attachments), `.mcp.json`, `CLAUDE.local.md` and `AGENTS.override.md` at the root (`AGENT_LOCAL_PATHS`). Gate checks
must never run in a pooled worktree that the gate owns: they run in the builder's own worktree, or in oIDE's own check
worktrees, which never enter the pool.

#### Pre-warming

Recycling helps only once an agent has finished. `WorktreePrewarmer` (`services/worktree-prewarm.ts`) also has the pool
make worktrees ready ahead of time (`WorktreePool.prepare`), so an agent Autopilot starts finds its dependencies there.

- **A new one**, while a trusted project has fewer ready worktrees than the least of: the cards Autopilot will start
  next (`wanted`), and the project's Keep up to N. Those are the eligible cards of its boards with Autopilot on
  (`AutopilotService.status()`, `eligible`; none while Autopilot is paused, or on a board held by `paused`). A board
  that holds on nothing, on `no_slot` or on `gate_reserve` (a slot kept free for work being verified,
  [autopilot › The governor](autopilot.md#the-governor-hard-rule-6)) counts all of them, whether or not a running slot is free now: its next
  card starts the moment a builder ends its turn, too soon for a worktree to be made then, so they are made while
  every slot is busy. A board held by anything else (`main_failing`, `review_wip`, `daily_cap`, `usage_ceiling`,
  `rate_limited`, `signed_out`, `untrusted`) counts only as many as there are free Max running slots (less the agents
  queued for one). An agent that starts in one has its setup noted as `prewarmed` (`take` says so; a finished agent's
  worktree is `reused`). `WorktreeManager.prepare`: detached on the
  default branch, in the project's worktree folder (`ready`, `ready-2`, ...). Then the project's setup, the same
  command, time limit and trust rule as an agent's (`runAgentSetup`).
- **A refresh** of a ready one whose setup key is not that of main's tip, whatever the cards say:
  `WorktreeManager.refresh` (main checked out, ignored files kept) and the setup again. If that fails, it is deleted.
- **Main needs nothing installed** (no `.oide/setup`, and no lockfile at the root or the install turned off): none is
  made, and ready ones with dependencies in them are deleted at once (`dropInstalled`), whatever the CPU does: no setup
  would take the old `node_modules` out. `take` asks the same before it hands one out. A commit git could not read is
  not "nothing": nothing is deleted until the next look. A worktree whose setup key could not be read is stored as
  `UNKNOWN_SETUP_KEY`, so it is refreshed or deleted, never taken for one with nothing in it.
- **When.** One at a time per project, started only while the CPU is under the checks' threshold (`cpuLoadSampler`,
  `CPU_THRESHOLD`; not known yet counts as busy). It looks when Autopilot's status, the pool, a setting, a project's
  trust or main changes, and every minute; while work waits for the CPU, at the CPU only, every 5 seconds.
- **Stopping.** At once when the machine gets busy (the CPU is looked at every 5 seconds), the project is removed or loses its
  trust, or the pool is turned off or full (a finished agent's worktree wins over one being made). The setup itself can
  be what makes the machine busy: a stopped one keeps its folder, is not ready, and is gone on with after 1 minute,
  then 2, 4, up to 30 (or deleted, once the pool is full without it). The same waits follow a failure, unless main's dependencies change first.
- **Never half made.** The entry is stored as `preparing` before git makes or touches the folder and until its setup
  passed. `take` never sees it. A quit stops the setup and leaves the folder; the next start deletes it (`restore`).
- **Status.** `git.readyWorktrees` and the event `git.readyWorktreesChanged` (`ReadyWorktrees`): "2 worktrees ready",
  "Preparing a worktree…" in Settings › Projects and under Project in Autopilot readiness (`readyWorktreesText`).

Tests: `worktree-prewarm.test.ts` (the real pool, a fake Autopilot status and setup), `recycle.test.ts` (git),
`test/integration/warm-worktrees.test.ts` (the real Autopilot).

### Clean up worktrees: every archived agent

**Settings › Agents › Clean up worktrees** (`agents.cleanup`: `right-away`, `after-7-days` (default), `never`) applies
to every archived agent with a worktree of its own (not the project folder, not an artifact folder): merged in oIDE
(Merge, local landing), a PR merged on the forge, done (auto-archived when the session ends as Done) and archived by
hand. Discard keeps its own dialog's choice. All of it is `GitService` (`git.ts`):

- **When.** Merge, landing and a merged PR stamp the key before the archive; `AgentsService.archiveAgent` calls
  `GitService.noteArchived` right after an archive as `completed` or `archived-by-user`. The key is
  `ui_state` `wtcleanup:<agentId>` → `{ at, reason }` (`merged`, `pr-merged`, `completed`, `archived-by-user`), plus
  `decided: true` for a delete the archive decided itself (it goes whatever this setting says, without the
  uncommitted-work check: those worktrees are throwaway), and `tries` / `nextAt` after a failed delete. Right away: the
  delete runs in the background after the archive (or Merge) returns, never inside it, and the key stays until it
  settles. The sweep `sweepArchived` runs at start and on every `CleanupScheduler` tick (every 5 minutes, through
  `GitService.track` so dispose waits for it, one run at a time; one agent's delete never runs twice at once): After 7
  days deletes the worktree once 7 days have passed since `at`, **without a restart**; with Right away it finishes
  deletes a quit or a failure interrupted. A failed delete waits out a backoff on the tick (5, 10, 20 … minutes, at
  most 2 h, as the cleanup queue); the start-up sweep tries it at once. Never: nothing is stamped or swept (decided
  deletes still are). Keys an older
  version wrote for merged agents (`merged:<agentId>` → the merge time) are moved to `wtcleanup:` as `merged` by the
  sweep, so nothing pending is lost on upgrade.
- **Never loses work** (`cleanUpNow`). A worktree with uncommitted or untracked (not ignored) files is kept and logged
  (`kept_uncommitted`); a locked worktree, one another agent works in, or an agent back on the Wall is left alone. The
  branch `oide/<slug>` is deleted only when all its commits are in the main checkout (`fullyMerged`); otherwise
  `removeWorktreeOf(id, { deleteBranch: false })` deletes the folder and keeps the branch with its commits (it then
  shows under [leftover agent branches](#leftover-agent-branches-and-worktrees)). The warm pool keeps its rules: only
  merged or discarded builders go in; everything else goes through `deleteWorktreeFolder`, so the cleanup queue still
  retries a held folder.
- **After.** As before: the archived summary gets `worktreeRemoved: true` and `resumeBlocked: WORKTREE_GONE`
  ("worktree deleted" in Archived; Resume is blocked) and `agents.archived` is emitted. A delete that throws keeps the
  key for the background sweep. Each agent Clean up worktrees handled sends `worktree_cleanup` (`reason`, `when`,
  `outcome`; `failed` once, at the first failure); a delete the sweep finishes after a failure sends
  `worktree_delete_retried_ok` with `source: 'sweep'` ([telemetry](telemetry.md)). Tests: `worktree-cleanup.test.ts`
  (real repositories), `git.test.ts` (a merged PR whose delete fails once), and
  `test/integration/worktree-cleanup-durable.test.ts`.

### Leftover agent branches and worktrees

Agents that are gone leave `oide/*` branches and worktree folders behind (archived agents keep their folder for
Unarchive until [Clean up worktrees](#clean-up-worktrees-every-archived-agent) deletes it, and their unmerged branch
after that; deletes that failed leave stray folders; Autopilot starts agents on its own). oIDE never deletes
a branch by itself: Settings › Projects › **Agent branches and worktrees** lists them and a person
deletes them ([screen-settings](screen-settings.md#agent-branches-and-worktrees)). The one exception is for
folders only: [the automatic orphan sweep](#the-automatic-orphan-sweep) removes worktree folders no agent owns
any more ([ADR 0055](../../adr/0055-sweep-orphaned-worktree-folders-automatically.md)).

`leftovers.ts` (package): `listAgentBranches(repo)` (`for-each-ref refs/heads/oide/`: name, tip, committer
date), `mergeBases(repo, default)` (the local default branch and `origin/<default>`, when they exist),
`mergedAgentBranches(repo, bases)` (`for-each-ref --merged=<base>` per base), `commitsNotIn(repo, branch,
bases, limit)` (what a delete would lose: `rev-list --count` and the newest `limit` subjects of
`<branch> --not <bases>`), `uncommittedCount(path)` (`git status --porcelain`, renames counted once,
ignored files not), `folderSize(path, { maxEntries })` (walk without following symlinks or junctions,
`capped` past 300,000 entries). `GhCli.prList(cwd, { state })` is one `gh pr list --json
number,state,url,isDraft,headRefName,headRefOid` per state (open, merged).

`LeftoversService` (`apps/desktop/src/main/services/leftovers.ts`, on `GitService.leftovers`) joins them:
registered worktrees in oIDE's two roots (or on an `oide/*` branch anywhere), every `oide/*` branch, and
folders in the roots git no longer lists; [ready worktrees](#warm-worktrees) are only counted (`ready`). Each row gets its agent (an agent on the Wall by branch or folder,
else an archived one from `agents.archivedCheckouts`), merged (ancestry, or a merged PR whose `headRefOid` is
the tip: squash merges), unmerged commits, uncommitted files, the open PR, and a `blocked` reason:
`live-agent`, `open-pr`, `pr-unknown` (pushed to `origin` and the open-PR list could not be read),
`checked-out` (main checkout, or a worktree outside the roots), `locked`. `remove(projectId, items)` runs one
at a time per project, re-reads the list, refuses blocked rows, an unmerged branch without the exact
`confirmSha`, and uncommitted files without `discardUncommitted`; then removes the folder with
`WorktreeManager.remove(force)` (only inside the roots) and/or `git branch -D -- oide/<slug>`, prunes and
emits `git.changed`. The startup notice about orphaned worktrees points here. `exclusive(projectId, fn)` is
that per-project lock, shared with the orphan sweep.

#### The automatic orphan sweep

`OrphanSweep` (`apps/desktop/src/main/services/orphan-sweep.ts`, [ADR 0055](../../adr/0055-sweep-orphaned-worktree-folders-automatically.md))
runs on the cleanup tick (`CleanupScheduler.sweep`, after the archived-agent sweep and the trash sweep), per open
project, at most once an hour per project (`ORPHAN_SWEEP_INTERVAL_MS`), and not at all while Settings › Agents ›
Clean up worktrees is Never. Untrusted projects too: deleting a folder runs no project code. A project whose roots
hold no folder costs one `readdir`; otherwise, under `LeftoversService.exclusive`, it reads `list` and
`orphanRefusal(row, roots, archivedKeeps)` decides each row. It deletes:

- a folder in the roots git does not list (`registered: false`) that no agent and no ready worktree owns;
- a registered worktree in the roots with no `blocked` reason (`live-agent`, `open-pr`, `pr-unknown`,
  `checked-out`, `locked`), `uncommitted === 0`, no agent on the Wall, and no archived agent that still keeps it
  (`archivedKeeps`: its summary is archived, its `worktreePath` is this folder and `worktreeRemoved` is false; an
  agent waiting for its After 7 days time, or kept by Discard, keeps it).

Never: a folder changed in the last hour (`ORPHAN_MIN_AGE_MS`: a worktree being created looks orphaned for a
moment), an unregistered folder with a `.git` folder of its own (a clone), a folder in the cleanup queue, one that a
live agent or the pool uses when checked again right before the delete, the roots themselves, the main checkout, ready
worktrees, the landing, gate-batch and base-check worktrees (`<userData>/landing-checks`, `gate-batches`,
`base-checks`) and anything outside the roots. **Folder only**: it never deletes a branch, so unmerged commits stay
on their `oide/*` branch for a person. Deletes go through `AgentsService.deleteWorktreeFolder(projectPath, path,
false)` (`WorktreeManager.remove(force)`, the cleanup queue when it fails), then `git worktree prune`. A pass that
removed or failed to remove something sends `worktree_orphans_swept` ([telemetry](telemetry.md)). Tested on real
temp repositories in `orphan-sweep.test.ts`.

Path comparisons go through `pathKey()` / `samePath()` / `isInside()` (`paths.ts`), which case-fold
on Windows and macOS. git prints `C:/x` on Windows; entries are normalised to native paths.

### Why a worktree can't be deleted on Windows

A real incident (2026-11-25): discarding an agent left "Could not delete the worktree folder …
because a program is using a file in it", and the folder (68,687 entries from a `pnpm install`,
16,820 paths over 260 characters, 6,095 junctions) never went away. Five separate causes:

| Cause | What happened | What oIDE does now |
| --- | --- | --- |
| **Paths over 260 characters** | `git worktree remove --force --force` (git 2.51) fails with `Filename too long` unless `core.longpaths` is on. | The runner passes `-c core.longpaths=true` on Windows to every git call, and the folder is deleted by `fs.rm`, which handles long paths. |
| **pnpm junctions** | git fails with `Directory not empty` on `node_modules` junctions (longpaths does not help). Worse, **git follows a junction and deletes the files of the folder it points to**, even outside the worktree (a `link:` or `file:` dependency, a global store). | oIDE no longer deletes worktrees with `git worktree remove`: it runs git's safety checks itself, then `fs.rm` (removes a junction without following it), then `git worktree prune`. Tested with a junction to an outside folder that must survive. |
| **Misread errors and retries that compound** | Those git messages were treated as file locks and retried 5 times with backoff (~9 s) before falling back; and `fs.rm`'s own `maxRetries` retries per directory level, so one held folder deep in the tree made the delete hang for minutes. | Only `EBUSY` and "being used by another process" count as a lock (`isLockError`, `isLockedFileError`). `removeTree` retries the whole tree a few times with `maxRetries: 0` per try (a few seconds at most). |
| **Daemons that keep the folder as their current directory** | An agent ran `docker`; Docker Desktop (`com.docker.backend.exe`, `com.docker.build.exe`, `docker-sandbox.exe`, `wsl.exe`, `wslhost.exe`) started from the worktree and daemonized, so `taskkill /T` on the agent never reached it, and it held the worktree root open (`EBUSY` on `rmdir`). Restart Manager sees files, not folders, so it found nothing. | On a failed delete, `reliability/folder-holders.ts` lists the user's own processes with a handle on the folder (Windows: the system handle table through a fixed PowerShell script, folder passed in an env var, C# helper compiled through CodeDom rather than `Add-Type` so no module is autoloaded; macOS/Linux: `lsof +d`; 25 s timeout, of which the Windows handle scan itself takes at most 8 s) and the notice names them: "Docker Desktop (com.docker.backend.exe) still has this folder open. Quit it, and oIDE will finish removing the folder." oIDE never ends programs it did not start. After an agent stops or is archived, the same scan (Windows, best effort) warns in the agent's log when something still holds its worktree. |
| **oIDE itself, through Electron's asar support** (2026-11-27, the most common cause in the logs) | Electron patches `node:fs` in the main process so that any `*.asar` file looks like a folder, and it opens every archive it touches and keeps the handle in a process-wide cache that is never closed. Every worktree with `node_modules` has one (`electron/dist/resources/default_app.asar`). `fs.rm(worktree)` walked into it and failed with `EBUSY: rmdir '…\default_app.asar'`; from then on oIDE held the file open, so neither its background retries nor Explorer could delete the folder until oIDE quit. The holder scan never showed it because it leaves oIDE's own process out. | Every delete and every read of user folders in main goes through `plainFs` / `plainFsPromises` (`@oide/git`, `plain-fs.ts`): Electron's unpatched `original-fs`, plain `node:fs` outside Electron. Used by `removeTree`, the cleanup queue, `diff.ts` (untracked files), Files (tree, read, write) and Files › Search. `plain-fs.test.ts` runs the real Electron binary on a folder holding `default_app.asar`: `node:fs` gets `EBUSY`, `plainFs` deletes it. New code in main that touches files in a project or worktree should use `plainFs` too. |

The folder then waits in `<userData>/pending-cleanup.json` (so does one any other error left on disk, as `other`) and
is retried every 5 minutes while oIDE runs (backoff per folder: 5, 10, 20 … minutes, at most 2 h) and at every start, in
the background once the window is open ([Start-up cleanup](#start-up-cleanup)); "Finished removing <name>" when it goes, and Settings › Diagnostics lists the folders with Retry now and Show
holders ([reliability](reliability.md#windows)). After 20 tries (3 for an `other` error) oIDE stops trying on its own
but keeps the entry, marked `gaveUp`: it stays listed, and Retry now still works. The archived-agent sweep and the
trash sweep run on the same 5-minute tick, so no delete waits for a restart.

### Start-up cleanup

None of the worktree cleanup at start holds up the window. `createCoreServices` starts `runStartupCleanup`
(`apps/desktop/src/main/services/startup-cleanup.ts`) with `void` right after `agents.restore()`, and reports at once
only what needs no git or disk walk ("Project folder not found: <path>", from `existsSync`). The background job then
runs, in order, so the git and disk work at start never runs all at once:

1. The pending-delete queue through `CleanupScheduler.runAtStart()` (every folder, no backoff, gave-up ones left for
   Retry now). The scheduler runs one queue run at a time (a run waiting for another loops until none is running), so
   the first 5-minute tick and Retry now wait for it. "Finished removing <name>" and "oIDE stopped trying …" come from
   the scheduler's callbacks; the job adds "Still could not delete <path> …" for the folders still held.
2. `git worktree prune` and the orphan scan of every project that exists, at most 2 projects at a time
   ("<project>: N orphaned worktrees found").
3. The worktree trash (`sweepTrash`), then the archived agents' worktrees (`sweepArchived`).

A notice of this job found before the window flushed its start-up notices waits in `Services.notices`; after, it is
sent at once (`notify`). Only the start-up queue run holds its notices that way: a tick or Retry now sends "Finished
removing" and "oIDE stopped trying" at once. `Services.startupCleanup` settles when the job is done (tests wait on it
before they look for its notices). A failing step is logged (`ctx.log.warn`) and the next one still runs; after dispose no further step starts.
Nothing awaited at start needs the prune: `create` and `prepare` never take a path or branch git still lists, and
Unarchive (`restore`) prunes its project itself when a stale entry holds the branch. Leftover reviewers are archived in
the background too (`ReviewerService.recover`). Tests: `startup-cleanup.test.ts`, `cleanup-queue.test.ts`.

## Status, diffs, log (`status.ts`, `diff.ts`, `patch.ts`, `log.ts`)

- `status(repo)` parses `git status --porcelain=v2 --branch -z --untracked-files=all` (with
  `GIT_OPTIONAL_LOCKS=0` so background polling never takes `index.lock` from an agent);
  `syncState(repo, { lastFetchAt })` → protocol `SyncState`.
- Diffs compare **the merge-base with the base ref against the working tree**, which equals
  `git diff <merge-base>...HEAD` plus uncommitted changes with each file counted once; untracked,
  non-ignored files are added (text files get a synthesized `@@ -0,0 +1,N @@` patch; NUL bytes or
  > 2 MB → binary). An untracked symlink is shown as git stores it, its target path as a one-line
  file, and is never read through (`lstat`, 2026-11-29). `includeUncommitted: false` restricts to commits.
  - `diffStat(worktree, base)` → `DiffStat`; `numstat()`; `changedFiles()`; `diffSummary()` (stat and
    changed files from one pass, used by `WorktreeManager.info`); `fileDiffs()` → `FileDiff[]`
    (`patch` is the hunk text from the first `@@`). `numstat` counts an untracked file's lines from its
    bytes (`countAddedLines`, same count as the synthesized patch) and reads them 8 at a time.
  - A diff refresh in main (`GitService.refreshDiff`) sends `git.changed` only when the counts or the
    branch's git state moved (one `git for-each-ref`: branch tip, upstream and ahead/behind, the branch
    on origin). Only for a checkout a live watcher covers; any other (untrusted project, or a watcher
    that failed to start or waits to restart) notifies on every refresh without reading the state.
  - Checkouts are watched in the [file watcher process](reliability.md#the-file-watcher-process), never in main: in a
    trusted project its own folder, and each agent's worktree from when the agent gets it, again after a restart of oIDE
    or Unarchive (`AgentsService.openWorktree`), until it is deleted or the agent is archived. So a file anyone changes there
    moves the diff counts. An archived agent's kept worktree is let go (`letGoOfWorktree`) unless another agent on the Wall works
    there, and its files still open; a project's own folder is never let go this way. `unwatch` resolves once the watcher is
    closed, also for a second caller, so a delete right after the archive waits for it (Windows). A running
    watcher that reports an error (events lost, or that process was lost) is
    closed and started again for the same checkout (`GitService.watchLost`): after 1 s, doubling while
    errors repeat up to 5 min (`WATCH_RETRY_MS`, `WATCH_RETRY_MAX_MS`), from 1 s again once one ran for a
    minute. Until it is back `isWatching` is false, so quick open refreshes its index by age. The error and the restart
    each report one change with unknown paths (`null`). A first subscribe that fails because the process was lost
    (`WatcherLostError`) waits and tries again the same way, with one such change once it is up; one that fails for the folder
    itself (say `ENOSPC`) is dropped. `unwatch`, `unwatchProject` and `dispose` cancel the retry.
  - Diff flags override user config: `--no-ext-diff --no-textconv --no-color --src-prefix=a/ --dst-prefix=b/ -M`.
- `parseUnifiedDiff(text)` is a tolerant parser (renames, copies, new/deleted, mode-only, both binary
  forms, quoted/octal-escaped paths, CRLF, `\ No newline`); hunk bodies are consumed by their line
  counts so content that looks like a header is safe. `parseHunks(patch)` gives numbered lines for
  the Review UI.
- `log(repo, ref='HEAD', limit=20)` and `fileHistory(repo, path)` → `CommitInfo[]` with `agent` from
  the `Oide-Agent:` trailer (`%(trailers:key=Oide-Agent,valueonly)`), `message` = subject,
  `body` = the rest, `ts` in ms.

## Merge, overlaps, remote, PRs, commit

- `mergeLocal(mainCheckout, branch, { message?, autoStash? })` → `{ ok, conflicts, sha?, error?,
  blockedBy?, autoStash? }`: `git merge --no-ff --no-edit`; on conflicts lists them (`--diff-filter=U`)
  and runs `merge --abort`, so the main checkout is never left mid-merge. When git refuses because
  uncommitted (or untracked) files in the main checkout would be overwritten
  (`parseBlockedByLocalChanges`, which reads both git refusals, tracked and untracked), it recovers on
  its own: it stashes **only those files** (`git stash push --include-untracked` with literal
  pathspecs, message `oide: local changes set aside to merge <branch>`), merges again, and re-applies
  the stash by its commit (`git stash apply <sha>`, then drops that entry only, never another stash).
  `autoStash { files, restored, stash? }` reports it. If re-applying clashes with what was merged,
  `git reset --merge` undoes the partial apply (unrelated local changes stay), the files are left as
  merged, and the stash is kept (`restored: false`, `stash` names it): no conflict markers in the main
  checkout and nothing lost. If the second merge fails (conflicts), it was aborted, so the stash goes
  back onto the unchanged checkout. `autoStash: false` keeps the old refusal (`blockedBy` + an error
  that says to commit or stash). `autoStashNote()` words the outcome for the UI.
- `mergeRefInto(repo, ref, { message, trailers? })` → `{ ok, conflicts, merged, error? }` (2026-12-02,
  local landing): merge a local ref into the branch checked out in `repo` (`git merge --ff --no-edit`,
  never a rebase; a fast-forward when the branch has nothing of its own). Conflicts abort the merge, so
  the checkout is as before; `merged: false` when the ref was already in. Used by
  `GitService.mergeMainIntoBranch` to bring main into an agent's worktree before its checks run again.
- `revertMerge(repo, sha, { trailers? })` → `{ ok: true, sha } | { ok: false, conflicts, error? }`: undo a
  merge commit with a new commit (`git revert -m 1 --no-commit`, then a commit `Revert "<subject>"` with the
  trailers), never a reset; a conflict runs `revert --abort` and changes nothing. Local landing's Revert
  this merge.
- **Landing without a checkout** (`packages/git/src/land.ts`, ADR 0038 amendment 2026-12-10): `landingRemote(repo,
  base)` (`branch.<base>.remote`, else `origin`); `checkoutOf(repo, branch)` (the main checkout or worktree that has
  it checked out, from `git worktree list --porcelain -z`, or a detached one mid-rebase of it, from
  `rebase-merge|rebase-apply/head-name`); `operationInProgress(checkout)` (which operation is
  unfinished, or undefined: `rebase` or `am` from `rebase-merge` / `rebase-apply`, looked at first because a stopped
  rebase can have a CHERRY_PICK_HEAD of its own, then `merge`, `revert`, `cherry-pick` from their `*_HEAD`); `buildMergeCommit(repo, { target, pinned, message })` and
  `commitTree(repo, tree, parents, message)` (`git commit-tree`, the new commit's tree and parents read back, fail
  closed); `pushCommit(repo, remote, sha, branch)` (`git push <remote> <sha>:refs/heads/<branch>`, never forced:
  `moved` on a non-fast-forward rejection, throws with git's reason otherwise; the remote-tracking ref follows);
  `fetchBranchOf`; `followCheckout(checkout, sha)` (`git merge --ff-only`, nothing changed when git refuses:
  `local_changes` with `blockedBy`, `local_commits`, `busy`, `other`); `behindCount`; `gitAtLeast`; `revertTree(repo,
  merge, tip)` (`git merge-tree --write-tree --merge-base=<merge> <tip> <merge>^1`, git 2.40+); `stackMergeCommit(repo,
  { onto, pinned, message })` (one link of a landing batch: `git merge-tree --write-tree <onto> <pinned>`, then
  `commitTree` with those two parents; `conflicts` instead when they do not merge cleanly; git 2.38+).
- **Local landing in `GitService`** ([ADR 0038](../../adr/0038-landing-policy.md#local-landing-a-merge-queue-for-verified-work);
  used by the merge queue for projects whose How work lands is "Merge into main", [verification](verification.md#local-landing-a-merge-queue-for-verified-work)):
  `landingTarget(projectId, base, push)` names what work lands on: `<remote>/<base>` with push (`no_upstream`
  without a remote or that remote-tracking branch), else the local `<base>`. Without push there are two
  holds, each with a detail that names the cause: `main_dirty` only while an operation is unfinished where `<base>` is
  checked out (`operation`, the conflicted `files` and `more`, and `folder` when that is a worktree other than the
  project folder), "a merge is unfinished in the project folder, with conflicts in a.ts: finish or abort it"; and
  `main_not_base` when `<base>` does not exist locally (`branch`), "the branch main does not exist on this computer".
  The codes are older than these meanings and stay for stored states and telemetry: committing, stashing or switching
  branch ends neither hold. The project folder's own state holds nothing any more (before 2026-12-10:
  `localMainCheck`, `fastForwardMain`, `mainHead` and `pushMain`, with carve-outs for oIDE's own files; removed).
  `landingHead` reads the target's sha for retries, `checkoutBehind(projectId, base, sha)` how far the checkout of
  `base` is behind a landing. `landCommit(agentId, { base, push, target, beforeMerge })`, under the agent's
  `serialPush`: leftovers committed, the branch commit pinned, `beforeMerge` asked (false, or the branch moved or
  anything left uncommitted: `LandingChanged`), the target an ancestor of the pinned commit, then `buildMergeCommit`
  with the message Merge writes (`Merge <branch> (<title>)`); then `advanceTarget` under `serialPush('main:<project>')`:
  with push `pushCommit` (`moved`: the branch fetched, nothing landed; other refusals `push_refused`) and the checkout
  of `base` following best effort (`checkout: { followed } | { followed: false, behind, why }`); without push the
  checkout of `base` fast-forwarded (`blocked` with git's files when it refuses over local changes) or, checked out
  nowhere, `update-ref refs/heads/<base> <sha> <old>`. Every move goes to `onBaseMoved` with the target ref (`landed`:
  the agent). Then archive (`fullyMerged` against the new sha) and `keepCurrent()`. `landsOn` names
  `<remote>/<base>` for these projects with push on, so keep-current merges in, and landed notices name, the landing
  target. `mainFilesState(projectId, files)` (a hash of those files' status and content in the main checkout) tells
  the queue when to try a `blocked` agent again; `branchHas(agentId, sha)`; `mergeMainIntoBranch(agentId, base, sha,
  ref)` (under the agent's `serialPush`, leftovers committed first, `mergeRefInto`; a conflict keep-both did not
  resolve aborts the merge and sets the agent's `baseConflict` (target `ref`, the landing target's name: `main`, or
  `origin/main` with push; `targetSha` its sha; files, binary and submodules from `merge-tree`) as `mergeLandsOn`
  does, so Ask to resolve › keep-current, by a person or the gate's conflict round under Autopilot, can send it; a
  clean merge clears it); `mergeLocal(agentId)` is the Merge button only (auto-stash); `revertLocalMerge(projectId,
  sha, push, base?)`: with `base` and git 2.40+ built like landing (`revertTree`, `commitTree` on the target,
  `advanceTarget`), so local changes in the project folder are no obstacle; else in the checked-out branch (refused
  with local changes or when the merge is not in it; pushes the revert when the merge was pushed).
- <a id="landing-batches"></a>**Landing batches in `GitService`** ([ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-11-batches),
  [verification](verification.md#landing-batches)): `canBatch(projectId)` (git 2.38+); `stackForBatch(agentId, { onto,
  still })`, under the agent's `serialPush`: leftovers committed, the branch commit pinned, `still` asked, then
  `stackMergeCommit` with the message a queue merge has; `landBatch(projectId, { base, push, target, members,
  beforeMerge })`: every member's `serialPush` held (always taken in the same order), each still its pinned commit with
  nothing uncommitted, then one `advanceTarget` to the last commit. `onBaseMoved` hears one move per member, so a
  landed notice names whose work it was. `inLandingBatch` (set by core) makes `waitingToLand`, PR auto-fix and
  `sendBaseConflict` leave the members alone.
- <a id="the-landing-worktree"></a>**The landing worktree** (`LandingChecksService`, `landing-checks.ts`):
  `<userData>/landing-checks/<projectId>`, detached, oIDE's own, one per project with "Merge into main" and batches on.
  Made with `git worktree add --detach` at the first batch and kept: each run does `git checkout --detach --force <sha>`
  and `git clean -ffd` (untracked files; ignored ones such as `node_modules` stay), and makes it anew when that fails.
  `.oide/setup`, else the lockfile's install line (`worktreeSetup`, shared with the base worktrees), runs on first use
  and when its command or a root lockfile's content (`lockfilesHash`) changed since. One check at a time per project.
  Deleted (with `git worktree prune`) when the project leaves Merge into main, sets N to 1, loses trust or is removed
  (`retain`, `release`); one left by a quit is swept at startup, and checks wait for that. It is under neither
  worktree root, so it is never listed as an orphan.
- <a id="the-gate-batch-worktree"></a>**The gate batch worktree** (a second `LandingChecksService` with `folder:
  'gate-batches'`, [ADR 0050](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md),
  [verification](verification.md#gate-batches)): `<userData>/gate-batches/<projectId>`, detached and oIDE's own, made at
  the project's first gate batch and kept warm the same way as the landing worktree (checkout, clean, setup when it or a
  lockfile changed). The gate's batch checks run there, never in an agent's worktree or the project folder. Swept at
  startup, deleted with the project. It is under neither worktree root, so it is never listed as an orphan.
- **Which landing path** (`landingModeOf`, per project): `autoOpenPr` acts only for "Pull request", the merge
  queue only for "Merge into main", and `autoMergePr` asks the forge only while `forgeAutoMergeOn` (its switch
  on and the project not on "Merge into main"). The code paths are the same as before the landing mode; only the
  setting that drives them changed.
- `predictMerge(mainCheckout, branch)` → `MergeForecast { supported, conflicts, files, binary,
  submodules, target: { branch?, sha }, branchSha, behind, ahead, error? }`: `git merge-tree
  --write-tree -z <HEAD> <branch>` without `--name-only`, parsed by `parseMergeTree` (stage entries
  give the paths and mode 160000 submodules; the stable message types `CONFLICT (binary)` and
  `CONFLICT (submodule…)` mark the rest), plus `rev-list --left-right --count`. A git too old for
  `--write-tree` (< 2.38) gives `supported: false` with the error instead of throwing. Used by the
  merge dialog ([screen-review](screen-review.md#merge-conflicts)); main caches it per commit pair.
- `predictConflicts(repo, a, b)` → `{ conflicts, files, tree }` via `git merge-tree --write-tree
  --name-only --no-messages -z` (exit 1 = conflicts). Only commits count, not uncommitted edits.
- `detectOverlaps(projectId, projectRepo, LiveWorktree[], { predict })` → `OverlapWarning[]`:
  pairwise intersection of changed files (`intersectChangedFiles`, case-folded on Windows/macOS),
  then `predictConflicts` on the two branches.
- Agents see their peers ([ADR 0049](../../adr/0049-agents-see-their-peers.md)): main's `PeersService`
  (`apps/desktop/src/main/services/peers.ts`) answers the `peers` MCP tool ([mcp-server](mcp-server.md))
  for one agent: the other live branch agents of the same project (worktree exists, not archived, not in
  the project folder; never reviewers, board planners or artifact agents, never another project), each
  with its title, linked card title (the Autopilot card, else the first card it is linked to), status and
  `changedFiles` against its base, uncommitted edits included, cut to 40 with the files the caller changes
  too first (case-folded like `intersectChangedFiles`). Cheap on purpose: one diff per worktree, no
  `predictConflicts`. File paths only, never diff contents.
- `fetch(repo, { remote, prune, all })`, `pull(repo)` (`--ff-only`), `push(repo)` (sets upstream
  on first push). Also exported as `gitFetch/gitPull/gitPush` and `remote.*`. These are the only
  remote commands; only fetch runs without a click.
- `pushRemote(repo, branch?)` (2026-11-29): the remote a push that sets the upstream goes to (no
  upstream yet, or a named branch, as every Open pull request and Push to PR push is), as git would
  pick it: `branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote` only when the
  branch tracks its own name there (an agent branch made from `upstream/main` tracks its *base*, so it
  still pushes to `origin`), else `origin`, else the only remote. It used to hard-code `origin`, so a
  repo whose one remote is `github` could not push at all. Remote names from repo config that fail
  `isSafeRef` (e.g. `--receive-pack=<cmd>`) are never returned, `push` refuses such a `remote` and puts
  `--end-of-options` before the remote (SEC-21: a hostile `.git/config` could otherwise run a command).
- A push git refuses as non-fast-forward throws `GitError` with `PUSH_REJECTED` ("git push rejected:
  the remote branch has commits that are not in yours…") in place of git's hint-only tail.
  `isPushRejected(err)` matches only that message or git's per-ref line `! [rejected] a -> b (fetch
  first | non-fast-forward)`: never a hook or branch-protection refusal (`[remote rejected]`), nor a
  branch or URL that merely contains the words.
- `mergeRemoteBranch(repo, remote, branch, { agent })`: fetch `remote/branch` (explicit refspec) and
  merge it into `branch`, which must be checked out (`merge --ff --no-edit`, never a rebase; `--ff`
  overrides a user's `merge.ff=only`; message `Merge <remote>/<branch> into <branch>` plus the
  `Oide-Agent` trailer). A rewritten remote branch (a force-push, "Update with rebase") is refused,
  since merging it would duplicate every commit: an earlier tip of the tracking ref (its reflog,
  so a background fetch that already moved it does not hide the rewrite) that HEAD contains but the
  remote branch no longer does, or the same change on both sides as different commits
  (`rev-list --cherry-mark`). A conflict runs `merge --abort` and returns `{ ok: false,
  conflicts }`; `merged: false` means there was nothing new. Push to PR uses it when the PR branch
  moved on the forge (see [screen-review](screen-review.md)).
- `pullDiverged(repo, 'rebase' | 'merge')` (`gitPullDiverged`): the way out when `pull` can't
  fast-forward. `git pull --rebase --autostash` or `git pull --no-rebase --no-ff --no-edit --autostash`;
  on a conflict it lists the unmerged files, runs `rebase --abort` / `merge --abort` and returns
  `{ ok: false, conflicts }`, so the checkout is never left half-way. Other failures throw `GitError`.
- `GitError` messages drop git's `hint:` advice lines, so a toast shows the actual `fatal:` reason.
- PR lookups (the PR watcher and Source control's PR state) run only for projects with a git remote:
  main checks `git remote` once per project, caches it (refreshed on every fetch, and after 10
  minutes), and a local-only repo is skipped quietly; gh's "no git remotes found" corrects the cache
  instead of counting as a gh failure (no backoff, no warning).
- `new GhCli({ ghBinary?, ghArgs? })`: `available()` (installed and `gh auth status` ok; a yes is
  cached for the run, a no for 15 s (`GH_UNAVAILABLE_TTL_MS`), so a sign-in in a terminal is noticed
  without a restart; `refresh()` forgets a no at once and keeps a yes, as `gh auth status` also fails offline),
  `prView(cwd, branch)` → `{ state: open|draft|closed|merged, number, url }` or `undefined`,
  `prCreate(cwd, { title, body, base, head, draft })`. Everything is `undefined` when gh is missing
  or signed out, so the UI hides PR state. `ghArgs` go before every command (tests run
  `node test/fixtures/fake-gh.mjs`, a scripted stand-in that logs what it was asked).
- Auto-merge through the forge ([ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge)):
  `prMerge(cwd, n, { method, headSha })` runs `gh pr merge <n> --auto --squash|--merge|--rebase
  --match-head-commit <headSha>` (never without `--auto`; oIDE does not merge itself; pinned to the head
  it checked), `prAutoMergeOff(cwd, n | url)` runs `gh pr merge <n|url> --disable-auto` (with the URL gh needs no checkout),
  and PR lookups ask for `autoMergeRequest` (`PrInfo.autoMerge = { on, method? }`; an older gh that
  rejects the field keeps the other fields and auto-merge stays unknown). `branchRules(cwd, base)` reads
  `gh api repos/{owner}/{repo}/branches/<base>/protection` (needs admin rights; "Branch not protected"
  counts as read; without admin rights `…/branches/<base>` gives `protected` and the required status
  checks) and `…/rules/branches/<base>` (rulesets, read access): `protected` when either shows a
  required status check or a required approving review, `unprotected` when both were read and show
  none, `unknown` otherwise. `new GhCli({ run })` is the test seam for the gh process.
- `GitService.autoMergePr(agent, pr)` checks the PR head is the verified work by comparing
  `git rev-parse <headSha>^{tree}` in the worktree with the verification fingerprint (a
  [worktree fingerprint](#worktree-fingerprint) is the tree id `git add -A` would commit), so a commit
  of exactly the verified files matches and anything else does not.
- Issues (board sources, [kanban-boards](kanban-boards.md#sources-github-issues)): `issueList(cwd, { label, limit, state })`
  (`gh issue list --state open|closed --label=<label> --json number,title,body,url,author,updatedAt --limit ≤100`,
  parsed by `parseIssueList` with a Zod row schema; rows that do not fit are skipped), `issueView(cwd, url)` (Refresh
  from issue; a GitHub issue URL only) and `repoView(cwd)` (`gh repo view --json url` → host, owner, repository: the
  repository a PR goes to, compared with an issue URL before a PR body gets `Closes #<n>`).
- `composePr({ …, closesIssue })` ends the body with `Closes #<n>` (`withClosesLine`; not twice).
- `commit(repo, { message, files?, agent?, trailers? })` → `CommitInfo`. With `files`: `add -A` +
  `commit --only` for exactly those paths (deletions included, literal pathspecs). `agent` adds the
  `Oide-Agent:` trailer. Hooks and signing follow the user's config.

### PR auto-fix

Settings › Agents › Fix pull requests (`GitService.autoFixPr`, after every PR lookup, before auto-merge):
an open PR that conflicts with its base (`mergeable: conflicting`) or whose CI failed goes back to its
idle agent as a `merge-conflicts` or `ci-failure` message (marked `prFix`, "Fixing PR conflicts" /
"Fixing CI"), once per PR head, at most `MAX_AUTO_FIXES` (3) of a kind in a row; its submitted fix is
pushed to the PR once the [verification gate](verification.md#pr-auto-fix-interplay) allows it. Never a
stuck card:

- **"Resolving merge conflicts" left behind.** `mergeConflict` (set when oIDE sends conflicts: Ask to
  resolve, Conflicts with main) is cleared by the reducer only on `submit_for_review`. A turn that had it
  and ended without a submit (an error, the agent just ending) drops it in `noteSummary`
  (`noteConflictTurn`), as an unsubmitted `prFix` is; the next PR lookup sends the PR's conflicts again,
  counted within `MAX_AUTO_FIXES`. A question keeps it (the answer continues the resolution), and so does a
  person's Stop: they took over, and nothing of oIDE's resumes the agent they stopped. Conflicts with main
  that the keep-current path sent (`askToResolveBase`, the gate's `conflictRound`) come back as "Conflicts
  with main" for the same commit, so the next keep-current round knows them and sends nothing until main
  moves (a person can Ask to resolve): one gated round per main head, never a loop. A mark no turn was seen for (a
  restart) is dropped by `dropStaleConflict` in `autoFixPr` and in the keep-current round when the agent is
  not working on it (not queued, starting, running, needing a permission, paused or rate-limited) and
  either the conflicts are gone (the PR merges cleanly, two minutes after the send at the earliest, or
  `git merge-tree` of HEAD and the `targetSha` it was sent is clean) or it is older than 6 hours
  (`AUTOFIX_STALE_MS`). Never while the agent works.
- **Held, said once.** A conflicting PR on an Autopilot agent whose conflicts cannot be sent: over its
  budget per card, the gate working on it, Resume blocked, or its status (an error, a question, a pause).
  Only for a head oIDE would otherwise send (not already sent, given up on or past `MAX_AUTO_FIXES`).
  Once per PR head and reason: a debug line, a warning ("PR #12 conflicts with main, but Agent A is over
  its budget, so oIDE did not send it the conflicts. Continue it to let it fix them.", `prFixHeldLine`) and
  `pr_autofix` `held` with its `reason` ([telemetry](telemetry.md)). The agent carries `prFixHeld` while
  it lasts, and Review shows the same sentence next to the auto-merge line (`PrFixHeldNote`); the send, a
  clean PR or a closed one clears it. A working agent, a fix on its way or conflicts it is resolving are
  not held: nothing is stuck. Outside Autopilot nothing is said (the person is the one who continues it).
- **Auto-merge.** While the PR conflicts or a fix is on its way, `autoMergePr` asks nothing (and turns its
  own request off); once the fix is Verified and pushed, the next lookup asks again for the new head.

Tests: `services/git.test.ts` (PR auto-fix: the mark left behind, held reasons, and end to end from a
conflicting PR to auto-merge asked again), `services/keep-current.test.ts`.

## Keep waiting branches current (`GitService.keepCurrent`)

Settings › Agents › Keep waiting branches current with main (`agents.landing.keepCurrent`, off by
default; [ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-02-keep-waiting-branches-current-with-main)).
After each background fetch round (after the PR poll, before the issue sync) and after a local Merge,
every waiting branch agent (`ready-for-review` or `done`, trusted project, own worktree, no conflicts or
PR fix in progress, gate not running, nothing uncommitted) whose branch is behind what it lands on gets
that merged in. A "Resolving merge conflicts" mark left behind by a turn that never submitted is dropped
first ([PR auto-fix](#pr-auto-fix)), so it does not hold the round back for good:

- **Target.** `origin/<base>` for a branch that goes through a pull request (open PR, or the project's How
  work lands is Pull request), else the local `<base>`; whichever exists when only one does.
- **Clean merge.** `git merge-tree --write-tree` first; then `mergeLocal(worktree, <target sha>,
  { autoStash: false })` (the same `git merge --no-ff` as Merge, aborted on any conflict) in the agent's
  push queue, message `Merge <target> into <branch>` plus the `Oide-Agent` trailer. Never a rebase or a
  push. Then `onKeptCurrent` → [re-verify on its own](verification.md#re-verify-on-its-own-when-verified-work-changes)
  (checks only, the reviewer's pass is kept), and `pushKeptCurrent` pushes a PR branch once Verified again.
- **Merge into main projects: a probe, no merge** ([ADR 0038 amendment 2026-12-15](../../adr/0038-landing-policy.md#amendment-2026-12-15-keep-branches-current-leaves-clean-merges-to-the-merge-queue)). Where the project's How work lands is Merge into main and no PR is
  open for the branch (`landingMergesIn`), the setting does what work that lands on its own (below)
  gets with it off: behind, then `merge-tree`; a conflict goes at once (below), a clean merge is left to the merge
  queue (`behind`: no merge, no `onKeptCurrent`, no re-verify). Landing merges main in when the branch's turn comes
  (`mergeMainIntoBranch`) and checks the merged tree once; every earlier re-verify of the same branch was a run
  landing threw away (measured 2026-12-15: ~81% of Verified → merged was `checking`, Test ~95% of a run). Counted
  once per commit of main as `branch_kept_current { outcome: 'left_for_landing' }`. Pull request projects (and Manual)
  merge and re-verify as before: the PR branch must be current and checked before auto-merge.
- **Conflict.** Nothing merged. `AgentSummary.baseConflict { target, targetSha, files, binary,
  submodules, at }` (`Supervisor.setBaseConflict`; cleared once current again, or on submit) shows
  "Conflicts with main" on the tile and a note with **Ask to resolve** in Review
  (`git.askToResolve { source: 'keep-current' }`). With the gate on, `onBaseConflict` →
  `VerificationService.conflictRoundWhy` sends it as a gated round instead (`sendBaseConflict`). Once per target
  commit, unless the send was held (below).
- **Work that lands on its own** ([ADR 0038 amendment 2026-12-09](../../adr/0038-landing-policy.md#amendment-2026-12-09-work-that-lands-on-its-own-never-waits-on-conflicts)).
  `landsOnItsOwn(agent)`: the project's How work lands is Merge into main, or Pull request with auto-merge on, and the
  agent is an Autopilot agent or is linked to a card on a board with Autopilot on (`onAutopilotBoard`). Such agents are
  probed every round even with the setting off: behind, then `merge-tree`; a clean merge is left for landing
  (`behind`, no merge), a conflict sets `baseConflict` and goes to the agent as above. Local landing's `sendConflicts`
  uses the same rule.
- **A held send is tried again.** When the gate refused the send (`BaseConflictHeldReason`: a rate limit, the gate or
  a PR fix busy, its status, a stale "Resolving merge conflicts" mark, the send failing; or `budget` /
  `resume_blocked`, which wait for the person), `baseConflict.held { reason, tries, gaveUp?, since }` keeps it. A
  reason that clears is tried again by the next round on the same commit, at most `maxRounds` times
  (`agents.verification.maxRounds`), then `gaveUp` and over to the person. Said once when first held and once when
  oIDE stops; Review's note and the tile's badge title show `baseConflictHeldLine`.
- **PR branches.** An open PR whose branch conflicts with `origin/<base>` in `merge-tree` is sent by the round without
  waiting for GitHub's `mergeable`; the send marks `conflicts:<pr head>` handled in the PR auto-fix state, and a head
  PR auto-fix already handled is not sent again by the round.
- **Both sides only added lines.** In `mergeLandsOn` (so for keep-current and the gate-failed retry
  below), before the conflict path, with Settings › Projects › Resolve conflicts
  where both sides only added lines on (`agents.landing.keepBoth[projectId] !== false`, the default), the
  merge is tried with `mergeKeepingBothSides` (below). Resolved: committed, `baseConflict` cleared,
  `AgentSummary.keptBoth` set (`Supervisor.setKeptBoth`), `onKeptCurrent` → re-verify on its own (checks
  in full, and a [resolution review](verification.md) of the kept hunks when the last verdict passed; a
  failing check is a normal round). Otherwise the conflict path as above.
- **Gate failed work comes back** ([verification](verification.md#gate-failed-work-comes-back-when-main-moves)).
  The same round runs `retryGateFailed` for each agent first, whatever the setting: a waiting agent whose
  gate failed for reasons that were not its branch's (`AgentVerification.mainRetry`), on a head of the
  target it does not yet contain and the gate has not tried (`gateRetry.wants`), gets that head merged in by
  the same code (`mergeLandsOn`: merge-tree, then `git merge --no-ff` in the push queue) and the gate runs
  again (`gateRetry.start`). A conflict sets `baseConflict` for Ask to resolve and notes the head as tried;
  under Autopilot (or with the setting on) `onBaseConflict` makes it a gated round. A branch that already
  contains the head is left alone. `keepBranchCurrent` skips an agent whose failed state carries
  `mainRetry`: only its retry merges it up, together with the check run, so a merge made while the retry
  waits on a plan limit cannot put the head in the branch unchecked.
- Tests: `apps/desktop/src/main/services/keep-current.test.ts` (real repos, including two Verified
  agents where one is merged and the other is kept current and re-verified with no click, a Gate
  failed agent merged up and Verified with the setting off, once per head, and work that lands on its own: an
  agent on an Autopilot board gets its conflicts as a gated round with the setting off; a rate-limited send held and
  sent on the next round; `maxRounds` held tries then over to the person; over budget held; a PR conflict sent once
  and not again by PR auto-fix; Manual or no Autopilot board unchanged).

### Keep both sides of add/add conflicts (`keep-both.ts`)

[ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-02-conflicts-where-both-sides-only-added-lines).
`mergeKeepingBothSides(repo, ref, { message, trailers })` merges `ref` into the checked-out branch with
`git merge --no-ff --no-commit`. Every conflicted file must have all three stages (`git ls-files -u`),
regular files in one mode, no `merge=` driver or `-text` attribute, and be UTF-8 text under 1 MiB that
ends in a newline (at most 100 files). For each, `git merge-file -p --diff3 --marker-size=47` on the three
blobs (temp files) is classified by `keepBothSides`: a hunk whose base part is empty is **add/add**;
any other hunk means `needs_agent`. All add/add: each hunk becomes `ref`'s lines then the branch's,
written with `hash-object -w --no-filters`, `update-index --cacheinfo` and `checkout-index -f`, and
committed (`git commit -m`, hooks run as for any commit). Anything else, or any failure: `git merge
--abort`, the checkout as before. Returns `resolved` (merge commit, files with hunk counts and up to 50
hunks for Review), `clean` (git merged it without a conflict after all) or `needs_agent` (`reason`:
`changed`, `not_text`, `unsupported`, `too_many`, `git_failed`).

Used by keep-current and the gate-failed retry (`mergeLandsOn`, above) and local landing's `mergeMainIntoBranch` (after `mergeRefInto` found
conflicts). Conflicted files of every merge oIDE makes (also a local Merge's) are noted locally for
Usage › Flow's conflict hotspots (`apps/desktop/src/main/services/conflict-hotspots.ts`, kv
`merge.conflictFiles`, 30 days, never sent). Tests: `packages/git/test/keep-both.test.ts`,
`keep-current.test.ts` (rows added to the same table merge with no agent turn; a failing check after it
is a normal round), `conflict-hotspots.test.ts`.

## Landed work reaches working agents (`LandedNoticeService`)

Keep-current only helps agents that are already idle. A **running** agent can fold landed work in right
away, while its own diff is small and its context is fresh, so `services/landed-notice.ts` tells it to.

- **When.** The branch agents land on moves. `GitService.watchingBase` reads the watched refs
  (`git for-each-ref`) before and after: the main checkout's branch around a local merge
  (`mergeIntoMainCheckout`: Merge in Review), and every `origin/*`
  around a fetch (the background fetch round and Fetch), pull, push and a diverged pull; `fetchBranch`
  (Autopilot's hold on main) reports its own move, and so does [local landing](verification.md#local-landing-a-merge-queue-for-verified-work)
  (`advanceTarget`: the target ref's from and to, with no merge in any checkout). Every moved ref goes to `onBaseMoved` as
  `{ projectId, ref: 'main' | 'origin/main', from, to, landed? }` (`landed`: the agent oIDE just merged).
  Without the hook nothing extra runs.
- **Who.** Trusted project, Settings › Agents › Tell agents when they change the same files on
  (`agents.collaboration.overlapNotices`, the [overlap notices](agent-supervisor.md#overlap-notices)
  setting). The project's branch agents (the peer service) that are `running`, other than the one whose
  work landed, and whose branch lands on exactly that ref (`GitService.landingRef`, the same target as
  keep-current: `origin/<base>` through a PR, else the local `<base>`). Only then does git run:
  `git diff --name-only --no-renames from to` (the moved files), and the peer service's changed files of
  those agents (`changesIn` with a filter; uncommitted included). An agent whose files the move does not
  touch gets nothing (no tokens spent); one whose `HEAD` already has the new commit neither.
- **The notice.** `supervisor.send` of an `oide-notice` with `notice: 'landed'` (`LandedNoticeMessage`:
  `landed` {title?, cardTitle?, sha}, at most 10 `files`, `total`, `base`, `remote`, `conflicts?`), only
  when the agent is still `running` right before the send (mid-turn, no wake-up, no Max running slot).
  What landed is the merged agent and its card when oIDE merged it, else a live agent whose branch tip the
  move brought in, else the commit. `conflicts` is `predictConflicts` (`git merge-tree`) of the agent's
  `HEAD` and the new base: its committed work only. The text (`oideNoticeText`, at most 900 characters,
  `LANDED_NOTICE_LIMITS`) starts `[Heads-up from oIDE, not from the user]`, quotes titles and paths as data,
  says whether a conflict is predicted, and asks: at the next natural stopping point, commit, `git fetch`
  (remote base only), `git merge <base>`, resolve conflicts keeping both sides' intent, commit the merge
  and carry on; never rebase or force-push (the same rule as `syncContract`). Focus shows one line
  (`oideNoticeSummary`).
- **Once.** One notice per agent per base move: (agent, commit the base moved to) is remembered in memory,
  so the same move seen again (a local merge then its push, a second fetch) sends nothing. Moves of one
  project are handled one at a time, in order. Idle agents are left to keep-current.
- **Hotspots.** Nothing is noted here: `noteConflictFiles` still records files only when a real merge
  conflicts.
- **Telemetry.** `landed_overlap_notice` with `conflicts` (a conflict was predicted) and the bucketed file
  count ([telemetry](telemetry.md)).
- **Tests.** `landed-notice.test.ts` runs on real git worktrees: a local merge of A tells running B (same
  file, conflict predicted) and not C (other file); a fetch that finds `origin/main` moved in a local bare
  remote tells B with `git fetch` first; idle agents, the same move twice and the setting off send nothing.

## Worktree fingerprint

`worktreeFingerprint(worktree)` (`packages/git/src/fingerprint.ts`) answers "is this the same work as
before?" with a git tree hash. It copies the real index to a temporary file, runs `git add -A` with
`GIT_INDEX_FILE` pointing at the copy, then `git write-tree`, and deletes the copy. The real index and
the files are never touched. The hash changes on uncommitted edits and on new untracked files that are
not ignored, and stays the same after committing identical content (a commit does not change the
tree). Ignored build output never counts.

The copy keeps the real index's mtime (rounded down to the second). Git re-hashes "racy" entries, files
not older than the index itself, because a same-size edit in the same second as the index write still
matches the cached stat. A copy with a fresh mtime (what Linux and macOS give; Windows keeps it) made
those entries look safe, so an edit right after a commit could be missed and changed work looked
unchanged. A regression test pins the file and the index to the same second.

Measured checks ([verification](verification.md)) record it after a run and Review compares it again (`checks.changed`) to
show "Changed since these checks ran". It is taken after the run so files the checks write do not
count as a change. Later gate cards reuse the helper.

## Testing

`packages/git/test/*.test.ts` build real temp repos (`git init`, commits, clones, a bare origin,
worktrees, conflicting branches) with an isolated empty global git config. On Windows, run Vitest
from PowerShell or from Git Bash after `cd "C:/…"`: launched from a Git Bash `/c/…` working
directory, Vitest 5 fails every suite with "failed to find the current suite".

## Gaps

- No file watcher here (Files "an agent is changing this file" lives in the app).
- Conflict prediction ignores uncommitted edits; the overlap warning itself does include them.
- `gh` is the only PR backend; a GitHub-token route would go in the Git extension.
