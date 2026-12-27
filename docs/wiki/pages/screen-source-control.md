# Screen: Source control

Design: [../raw/design/SourceControl.dc.html](../raw/design/SourceControl.dc.html). Spec: "Project scope and
Source control" in the [build brief](../raw/build-brief.md). Code: `apps/desktop/src/renderer/src/screens/SourceControl/`.
Data meaning: [git-worktrees](git-worktrees.md). Frame and stores: [desktop-shell](desktop-shell.md).

## Layout

- Header: title + shared scope switcher (registry `scopeSwitcher: true`). Picking a project here also
  scopes the Wall and Files (`useScope`).
- Main column: "All projects" (or the project name) with "N projects · M agent worktrees", the
  one-line explainer, then one card per project in scope.
- Right column (`SidePanel.tsx`, `aria-label="Needs you"`): Ready to review, Heads-up, the shared-scope note.

## On a phone

Under 700px wide ([phone](phone.md)); at 1280px nothing differs.

- **One scrolling column** (`index.tsx`, `data-scroll="source-control"`): the right column's content first, Ready to review on
  top, then the projects. Not a sheet: Review is what a person comes for, so it is not behind a button. The two are keyed and
  change places in the DOM too, so reading and tab order follow the picture and turning the phone mounts neither again. The
  shared-scope note is hidden.
- **Worktree row**: it wraps instead of being a grid. Name and status; branch and base; changes and PR; Review and ···. What
  fits shares a line: a long name pushes the status below it. Names, branches and paths wrap and are never cut.
- **Card header and "Your changes"** wrap; the branch chip shows the whole branch name.
- **Dialogs**: the file and branch lists do not scroll by themselves, the dialog's body does, with title and buttons in view
  above the keyboard. In Switch branch a branch's note ("in a worktree") is under its name.
- By touch (`isTouch()`), Switch branch puts the focus on Cancel, not in the filter: the keyboard would cover the list. The
  Commit dialog still starts in its message, which has to be typed.

## Project card (`ProjectCard.tsx`)

| Part | Source |
| --- | --- |
| Name toggle (expand/collapse), `~/code/x` path, branch chip | `Project`, `git.sync` → `SyncState.branch` |
| Branch chip → **Switch branch** (`BranchDialog.tsx`) | The chip is a button (`aria-label` "Switch branch in <project>, now on <branch>") opening a dialog: a filter field, then **Branches** (local, current first and marked), **Remote branches** (remote-only, `origin/x` → checked out as a local `x` tracking it) and **Agent branches** (`oide/*`; ones checked out in a worktree are listed but disabled, the folder in `title`). Typing a new name (spaces become dashes) offers **Create branch <name> from <current>**; Enter takes the exact or only match, else creates. → `git.branches` / `git.switchBranch { branch, source: local \| remote \| new }` (`@oide/git` `listBranches` / `switchBranch`: `git switch --no-guess`, `switch --track`, `switch -c`). Uncommitted changes come along as in git; when they clash git changes nothing and the dialog shows which files are in the way. Main refuses while an agent works in the project folder (not stopped / error / done). Success toasts "Switched to <branch>" |
| "2 behind origin" + Pull / "1 to push" + Push / "Up to date" + Fetch | `syncView()` in `model.ts`; actions `git.pull` / `git.push` / `git.fetch` (`actions.ts`). The same Pull is offered in the Wall's Projects sidebar ([screen-wall](screen-wall.md)). The unpushed-commits card's Push reads "Pushing…" and is disabled while it runs; a successful Push toasts "Pushed <branch>", and Pull confirms with a toast from both the sidebar and Source control |
| Diverged: "2 behind origin · 1 to push" + **Pull…** + **Push…** | `syncView()` sets `diverged` when ahead and behind at once, so a fast-forward pull can't work and a plain push would be rejected. `runSync('Pull')` then opens `DivergedDialog.tsx` (mounted once in `App.tsx`, opened with `openDiverged()`; the sidebar's Pull opens it too) instead of calling `git.pull`; **Push…** (`ProjectCard.tsx`) opens it directly instead of calling `git.push`. When the sync state was stale and `git.pull` fails with git's "Not possible to fast-forward", the error toast carries a **Rebase or merge…** action that opens the same dialog. The dialog: **Rebase my commits on top** (recommended) or **Merge**, **Push to <upstream> when done** (on by default), a note that uncommitted files are set aside and put back → `git.pullDiverged { strategy, push, from }`. A conflict aborts in main and changes nothing; the dialog then lists the files and offers **Try merge instead** (after a rebase) or **Ask an agent to resolve** → `git.resolveDiverged`: an agent on a new worktree from the local branch runs `git merge <upstream>` and resolves; merging its branch back leaves main ahead only, ready to push. A push that fails after a good rebase/merge toasts a warning with git's reason. Since 2026-11-29 `runSync('Push')` (Review's project-folder Push, the merge toast's Push) also opens the dialog on a diverged branch, and a Push git rejects as non-fast-forward (`PUSH_REJECTED`, `isPushRejectedError` in `model.ts`) fetches, then toasts **Rebase or merge…** (diverged) or **Pull** (only behind) instead of git's raw hint text |
| Your changes on main + Commit… | `SyncState.dirtyFiles`; `CommitDialog.tsx` (message, per-file checkboxes, Ctrl/Cmd+Enter) → `git.commit` (`files` omitted when all are picked). While the commit runs, Cancel is disabled and Esc / scrim are ignored, so the result (toast) or the error stays in context; the typed message survives closing and reopening |
| Your changes on main + Revert… | `RevertDialog.tsx` (per-file checkboxes, "can't be undone" warning, Cancel focused, danger button) → `git.discard` (`files` omitted when all are picked): `@oide/git` `discard()` runs `git restore --source=HEAD --staged --worktree` on tracked paths (both sides of a staged rename) and `git clean -f` on untracked ones, literal pathspecs; only paths `git status` reports as changed are touched. While reverting, Cancel is disabled and Esc / scrim clicks are ignored, so the dialog stays until the operation finishes |
| Agent worktrees · N | `git.worktrees`; row = status dot, agent title (→ Focus), `branch · from main · 2 behind`, status, `7 files · +214 −37`, PR state, Review (blue when ready-for-review), ··· menu; right-click (or the Menu key / Shift+F10) on the row opens the same menu |
| Row menu: right-click (`useContextMenu`, surface `source_control_worktree`) and the ··· menu (portalled `Menu`, so the card's `overflow: hidden` does not clip it or add a scrollbar), built from one item list | Review and Open in Focus (when the row has an agent) · Copy branch name, Copy worktree path (clipboard, with a toast), Open in Files (`files` with the worktree as root), Open folder (`shell.revealPath`); both folder items are disabled on orphaned rows · Reconcile with … (enabled only when the row is in an overlap → `git.reconcile`), Remove worktree… (confirm → `agents.remove { deleteWorktree: true }`, or `git.pruneOrphans` for orphaned rows). The right-click menu has separators between the three groups; the ··· list has none. A right click inside a portalled menu or the confirm dialog does not reopen it. |
| Recent commits on main (collapsed by default) | `git.log { ref: 'HEAD', limit: 20 }`; who = `commitAuthor()`: `Oide-Agent` trailer → "<name> agent", a `Merge a/b` subject → "You, from an agent", else "You" |

Status column collapses needs-permission / has-question / error / rate-limited into "Needs you"
(as drawn); `turn-ended` reads "Turn ended" in the neutral ink-3, because it waits for nothing; `waiting-on-job` reads "Waiting on a job" in the running green. PR column: `prView()` ("No PR", "Ready to open" when ready-for-review, "Draft PR #18",
"PR #n open", "Merged #n"); the column is hidden when `git.prAvailable` says gh is unavailable.

## Right column

- **Ready to review**: agents in scope with status `ready-for-review` → Review (not artifact agents:
  no branch or diff, their tile opens the artifact, [ADR 0026](../../adr/0026-artifact-agents-end-ready-for-review.md)). Subtitle
  "project · 8 files · checks passed" (failed checks counted; warnings do not fail).
- **Heads-up**: every `OverlapWarning` in scope: "Two worktrees change the same file", both agent
  titles and the files; the last sentence follows `conflicts` (true: needs a fix, false: merges
  cleanly, unknown: may need a fix). "Ask an agent to reconcile" → `git.reconcile`, the spawned
  summaries go into the agents store.
- **Unpushed commits**: projects with `ahead > 0` → "docs-site has 1 unpushed commit" + Push.

## Data (`gitStore.ts`)

`useGit` keeps `ProjectGit` per project (`sync`, `worktrees`, `log`, `overlaps`, `prAvailable`,
`error`, `loadedAt`), loaded with five parallel calls (not-implemented answers become empty state;
other errors show in the card). `useGitData(projectIds)` loads them and reloads a project on
`git.changed { projectId }`. A load asked for while one runs makes one more follow: the running one may have read git before the
change (a commit). Review and Files reuse the same store (`findWorktree`, `useProjectGit`).

## Tests

`BranchDialog.test.tsx`: the chip opens Switch branch; local, remote and new branches call `git.switchBranch`; a failed switch keeps the dialog open with git's reason.
`SourceControl.test.tsx`: cards per project from the mock bridge, sync label/action, heads-up and
unpushed notices, scope switching filters cards and calls `scope.set`; the loading state; label helpers.
`phone-source-control.spec.ts` ([testing](testing.md)): all of it at 390 and 360px by tapping, on two projects with an agent each.
`CommitDialog.test.tsx`: Cancel / Esc / scrim do nothing while `git.commit` is pending and the dialog
closes once it resolves; a failed commit keeps it open with the error; the message survives reopening.

## Deviations from the canvas

- The overlap card names the agents by their full titles (the canvas uses short names).
- A Spinner shows while a project first loads, with "Loading agent worktrees…" and "Loading commits…" (and
  "loading agent worktrees…" in the header count) instead of 0 / "No commits yet"; errors appear as a red line inside the card.
- Worktree rows are a fixed grid so they never wrap (but [on a phone](#on-a-phone)): below 1280px the status / diff / PR columns
  narrow (100 / 118 / 84px) and the name and branch meta truncate (full text in `title`).
- "Open pull request" is hidden or disabled with a reason when the project has no git remote (`git.prAvailable`).

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `source-control.worktrees` on the first agent worktree row (Review, and right-click or ··· to copy the branch or path, open the folder or remove the worktree).
