---
id: landing-and-merge
title: Landing and merging work
summary: How finished or Verified work reaches main: by hand, as a pull request oIDE opens, or merged into main by oIDE's local queue, with GitHub auto-merge and main CI watched.
areas: [landing, git]
screens: [review, settings]
commands: [settings.get, settings.update, checks.accept, git.mergeLocal, git.predictMerge, git.askToResolve, git.openPr, git.pushToPr, git.prAvailable, git.autoMergeGuard, git.autoMergeOff, git.mainCi, landing.status, landing.pause, landing.retry, landing.revert]
tools: [oide_invoke, agent_read, ui_open]
stations: [landing, merge, main-ci]
guide: [worktrees-and-review.md, screens/review.md]
---

# Landing and merging work

## What it is
Each trusted project has one choice in Settings › Projects › How work lands, kept on this computer only:
- Manual (default): nothing lands without a click. From Review the person opens a pull request through `gh`, or merges the worktree into main locally (`git merge --no-ff`; the dialog warns when the work is not Verified; a predicted conflict is sent back to the agent to resolve).
- Pull request: once work is Verified and unchanged since, oIDE opens the pull request itself, or pushes to the open one. Optionally it asks GitHub to auto-merge verified pull requests, only when the base branch requires a check or review, and turns that off again if unverified commits reach the branch.
- Merge into main: no pull request. Oldest first, oIDE merges main into the Verified work, runs the project's checks on that merged tree, and merges into main (and pushes, if chosen) only if they pass. It never force-pushes or rebases, can check several Verified changes together, and each merge offers Revert this merge.

oIDE also watches the default branch's CI through `gh` (main stays green): a red workflow adds one card to a board, and auto-merge can hold while main is red.

## When not to use it
- Work that is not Verified, failed, needs a person (protected paths), changed since verification, or sits in Won't do never lands on its own.
- Merge into main is wrong for a protected branch or a team that reviews pull requests: use Pull request.
- Under Manual, never merge or push unasked; show Review.

## Needs and produces
Needs a trusted project. Pull request needs `gh` installed and signed in, and a git remote. Merge into main needs declared, accepted checks. Produces pull requests, merge commits on main, revert commits, and archived agents once merged.

## Feeds and is fed by
Fed by the verification gate (Verified work) and by the person's choice in Review. Feeds main, which every working agent merges in again before it submits. Main CI failures feed a board card.

## Cost
A PR or a local merge costs no agent; the local queue runs the project's checks on this computer. Sending conflicts back wakes the agent: a Max running slot (default 3, one limit for the whole computer) and plan quota.

## How to drive it
- `settings.update`: change how work lands yourself when the person asks ("merge into main", "open pull requests"); do not send them to Settings for it. The key is `agents.landing.mode.<projectId>`, one per project, so the patch is { agents: { landing: { mode: { "<projectId>": "pull_request" } } } }. Its values:
  - `manual`: nothing lands without a click. Needs nothing.
  - `pull_request`: needs a trusted project.
  - `merge_main`: needs a trusted project with declared checks, or it is refused. Nothing lands until the person has also accepted those checks on this computer.
  The change has the usual countdown. The first time a project gets `merge_main`, and every later time while its push is on, oIDE asks the person in its own dialog instead, with Bypass all permissions on too: tell them to answer it. If they cancel, nothing changed.
  When the checks are not accepted yet, a second dialog follows at once: "Run these checks on agents' work?", with every command. Tell the person beforehand that this one comes too. If they decline the second, the mode stays on and the answer has `say`: nothing lands yet. Then say that, never that it is done; `checks.accept` asks again when they want it.
- To also push after each merge, set `agents.landing.localMerge.<projectId>.push` to true; oIDE's dialog asks for that too. The older switches `agents.landing.openPr` and `agents.landing.localMerge.<projectId>.on` are refused.
- `settings.get` with the `path` 'agents.landing.mode': the choice per project now; a project not listed is `manual`.
- `git.predictMerge`: would merging this agent's branch conflict.
- `git.mergeLocal`: merge it into the main checkout; waits for the person's confirmation.
- `git.askToResolve`: send the agent its merge conflicts to resolve on its own branch.
- `git.prAvailable`, `git.openPr`, `git.pushToPr`: check `gh`, open a pull request or push follow-up work; both confirmed.
- `git.autoMergeGuard` and `git.autoMergeOff`: the base branch rules for auto-merge, and turn it off for one PR.
- `git.mainCi`: main's last seen CI.
- `landing.status`: what the local merge queue works on and why it holds; `retrying` and `stopped` name Verified work whose landing failed, with the last error. `no_identity`: git has no name and email; the person runs `git config --global user.name "Your Name"` and `git config --global user.email you@example.com` on the computer oIDE runs on, as the user oIDE runs as, and landing goes on by itself.
- `landing.pause`: pause or resume the local queue for every project.
- `landing.retry`: after the remote refused a push, try one project's queue once more; confirmed by the person.
- `landing.revert`: revert a merge the queue made; confirmed by the person.
