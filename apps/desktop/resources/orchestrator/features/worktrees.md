---
id: worktrees
title: Worktrees, ready worktrees and overlaps
summary: Each agent works in its own git worktree on its own branch; oIDE keeps ready worktrees warm, lists leftovers and warns when two agents change the same files.
areas: [git]
screens: [source-control, settings]
commands: [git.worktrees, git.diff, git.overlaps, git.predictMerge, git.reconcile, git.readyWorktrees, git.leftovers, git.leftoverSize, git.leftoverRemove, git.pruneOrphans]
tools: [oide_invoke, ui_open, project_status]
stations: []
guide: [worktrees-and-review.md, screens/source-control.md]
---

# Worktrees, ready worktrees and overlaps

## What it is
By default every agent gets its own git worktree on a new branch `oide/<slug>`, from main or the current branch, so several work in parallel without touching the person's checkout. A worktree agent merges its base branch in when it starts and again right before it submits, so its branch is ready to merge; it never rebases, force-pushes or touches the base branch. If a trusted project declares a setup command (for example an install), it runs in each new worktree before the agent starts.

Ready (warm) worktrees save that setup time: where oIDE would delete a merged agent's worktree, it empties it and keeps it for the project's next agent, and for boards with Autopilot on it prepares some ahead of time. Settings › Projects › Keep up to N ready worktrees (0 to 8, default 2) sets how many.

Overlaps: when two live worktrees change the same file, Source control shows a heads-up with both agents and the files and predicts whether their branches merge cleanly. Agents also see their peers' files and keep edits small where they overlap.

## When not to use it
- The project folder directly fits a single quick edit the person wants in their own checkout, but only one agent at a time works there, and it gets no verification gate.
- Parallel agents on the same files invite conflicts: split the work by area, or run them one after another.
- Leftover branches are the person's to delete.

## Needs and produces
Needs a git repository. Produces a branch and a folder per agent, and its diff against the point where it left the base (committed, uncommitted and new files). After a merge, Settings › Agents › Clean up worktrees (after 7 days by default, right away, or never) removes the folder. Branches are never deleted by oIDE on its own; Settings › Projects › Agent branches and worktrees lists leftovers for the person.

## Feeds and is fed by
Fed by Spawn, `agents_start`, board cards and Autopilot. Feeds the diff in Focus and Review, the verification gate (checks run in the worktree), and landing. An overlap can feed a reconciling agent.

## Cost
Disk space per worktree, and setup time per agent unless a ready worktree is free. A reconciling agent is a full agent: one Max running slot (default 3, one limit for the whole computer) and plan quota.

## How to drive it
- `git.worktrees`: the project's worktrees; `git.diff`: an agent's changes against its base.
- `git.overlaps` and `git.predictMerge`: who changes the same files, and whether a merge would conflict.
- `git.reconcile`: start an agent that combines two overlapping agents' work.
- `git.readyWorktrees`: how many warm worktrees are ready for the next agents.
- `git.leftovers` and `git.leftoverSize`: leftover agent branches and folders, read only.
- `git.leftoverRemove` and `git.pruneOrphans`: delete leftovers or orphaned folders; only when the person asks, and each waits for their confirmation.
