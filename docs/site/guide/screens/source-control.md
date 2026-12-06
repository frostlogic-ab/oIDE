# Source control

Every project in scope as a card, plus a column of things that need you.

## Project card

| Part | What it shows and does |
| --- | --- |
| Name, path, branch | Click the name to collapse the card. Click the branch to switch branches. See [Switching branches](#switching-branches). |
| Sync | "2 behind origin" with **Pull**, "1 to push" with **Push**, or "Up to date" with **Fetch**. Only fetch ever runs without a click (every 10 minutes by default, Settings > Agents). Pull is fast-forward only. |
| Diverged | "2 behind origin · 1 to push" means origin has commits you don't and you have commits origin doesn't, so a fast-forward pull can't work. **Pull...** asks how to combine them. See [When main and origin have diverged](#when-main-and-origin-have-diverged). |
| Your changes on main | Your own uncommitted files, with **Commit...** (pick files, write a message) |
| Agent worktrees | One row per agent: status, title (opens Focus), branch, how far behind main, changed files and `+/-`, PR state, **Review**, and a menu |
| Row menu | Open folder, **Reconcile with...** (when two worktrees overlap), **Remove worktree...** |
| Recent commits on main | Who made each: "You", "&lt;name&gt; agent" (commits carrying the `Oide-Agent:` trailer), or "You, from an agent" for merges |

## Switching branches

Click the branch chip on a project card to open **Switch branch** for the project folder (the main checkout).

- **Branches**: your local branches, the current one first. Click one to check it out.
- **Remote branches**: branches on the remote you don't have locally yet. Clicking `origin/x` creates a local `x`
  that tracks it.
- **Agent branches**: `oide/...` branches. A branch an agent has checked out in its worktree can't be checked out
  here too, so it is greyed out.
- Type a name that doesn't exist to get **Create branch ...**, a new branch from the current commit. Enter picks
  the only match, or creates the branch.

Uncommitted files come with you, as in git. If they clash with the other branch, nothing changes and the dialog
names the files in the way: commit or revert them first. Agents in worktrees keep their own branches. While an
agent works in the project folder itself, switching is refused until you stop it or merge its work.

## When main and origin have diverged

If your main checkout has commits origin doesn't and origin has commits you don't, **Pull** opens a
dialog instead of a fast-forward. The Pull button in the Projects sidebar opens the same dialog. If the
sync state was out of date and a pull fails with "Not possible to fast-forward", the error toast has a
**Rebase or merge...** action.

1. Choose **Rebase my commits on top** (recommended) or **Merge**.
2. Leave **Push to &lt;upstream&gt; when done** ticked to push afterwards, or untick it.

Uncommitted files are set aside and put back. If the two sides conflict, oIDE aborts and changes
nothing. The dialog lists the conflicting files and offers **Try merge instead** (after a rebase) or
**Ask an agent to resolve**. That agent combines both sides on its own worktree, and merging its
branch back leaves main ahead of origin only, ready to push. If the push fails after a good rebase or
merge, a warning shows git's reason.

## Needs you

- **Ready to review**: agents that submitted their work, with file counts and check results.
- **Heads-up**: two worktrees change the same file. oIDE predicts whether the branches will merge
  cleanly (`git merge-tree`). **Ask an agent to reconcile** spawns an agent that combines the two.
- **Unpushed commits**: projects with local commits, with **Push**.

The PR column is hidden when the GitHub CLI is missing or signed out.

Details: [screen-source-control](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-source-control.md).
