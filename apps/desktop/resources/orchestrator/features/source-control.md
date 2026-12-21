---
id: source-control
title: The Source control screen
summary: Every project's main checkout and its agent worktrees: sync with origin, fetch, pull, push, commit, switch branches, discard, and what needs the person.
areas: [git]
screens: [source-control]
commands: [git.sync, git.fetch, git.pull, git.push, git.pullDiverged, git.resolveDiverged, git.commit, git.discard, git.branches, git.switchBranch, git.log, git.overlaps, git.reconcile]
tools: [oide_invoke, ui_open, project_status]
stations: []
guide: [screens/source-control.md, worktrees-and-review.md]
---

# The Source control screen

## What it is
Source control shows every project in scope as a card: its path and branch, sync with origin ("2 behind origin" with Pull, "1 to push" with Push, or "Up to date" with Fetch), the person's own uncommitted files on main with Commit, one row per agent worktree (status, branch, how far behind main, changed files, pull request state, Review), and recent commits on main with who made them (the person, an agent by its trailer, or a merge). A side column lists what needs the person: work ready to review, overlap heads-ups between worktrees, and unpushed commits.

It is for the person's own main checkout and the big picture of branches: keeping main in sync, committing their own edits, switching branches, and spotting agents that collide.

## When not to use it
- Judging one agent's diff: the Review screen.
- Landing agent work: Review's Open pull request or Merge, or the project's landing choice.
- Agents keep their own branches up to date with main themselves; there is no need to pull inside their worktrees from here.

## Needs and produces
Needs an open git project. Only fetch runs without a click (every 10 minutes by default). Pull is fast-forward only; when main and origin have diverged, Pull asks to rebase the local commits on top (recommended) or merge, and a conflict aborts and changes nothing. Switching branches carries uncommitted files and is refused while an agent works in the project folder. Discard is final: tracked files go back, untracked files are deleted. Produces commits, pushes and branch switches in the main checkout.

## Feeds and is fed by
Fed by agents' worktrees and merges into main. Feeds Review (Review on a row), and reconciling agents when two worktrees overlap. A diverged pull that conflicts can feed an agent that resolves it on its own worktree.

## Cost
Git operations cost no agent. Ask an agent to reconcile or to resolve a diverged pull starts a full agent: a Max running slot (default 3, one limit for the whole computer) and plan quota.

## How to drive it
- `git.sync` and `git.fetch`: how far main is behind or ahead, without or with fetching.
- `git.pull`: fast-forward pull of main.
- `git.pullDiverged`: rebase or merge a diverged main; pushing afterwards waits for confirmation.
- `git.resolveDiverged`: hand a conflicting diverged pull to an agent.
- `git.push`: push main's current branch; confirmed by the person.
- `git.commit`: commit chosen files on main with a message the person agreed to.
- `git.discard`: throw away uncommitted changes; only when the person asks, and confirmed.
- `git.branches` and `git.switchBranch`: list and switch branches of the main checkout.
- `git.log`: recent commits.
- `git.overlaps` and `git.reconcile`: overlapping worktrees, and an agent that combines them.
- `ui_open` with the source-control screen: show the person.
