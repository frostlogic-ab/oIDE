---
id: issue-sync
title: GitHub issues as board cards
summary: A board brings in a repository's labelled GitHub issues as cards, through the person's own gh CLI, so outside reports enter the same plan-approve-build line.
areas: [issues]
screens: [artifacts]
commands: [issues.status, issues.sync, issues.refreshCard]
tools: [board_read, board_update, oide_invoke, ui_open]
stations: [board, cards]
guide: []
---

# GitHub issues as board cards

## What it is
A kanban board can have up to five sources, each a GitHub issue label (oIDE suggests `oide`). oIDE reads the project's open issues with that label, and recently closed ones, through the GitHub CLI the person already signed in to (no token, no direct call to GitHub from oIDE). A new issue becomes one card in the source's column (Proposed by default, never the queue), its body starting "Imported from <url>". A changed issue adds a comment on its card; a closed issue adds "Closed on GitHub." and the card does not move. When an agent on an imported card opens a pull request, its body ends with a line that closes the issue. Best for teams that collect bugs and requests on GitHub and want them on the same board Autopilot works from.

## When not to use it
- Ideas the person says aloud: add cards with `board_update` directly.
- Turning a goal into a plan: a planning agent writes better cards than raw issues.
- Writing back to GitHub (labels, comments, closing by hand), Linear or Jira: not supported.
- Starting an agent straight from an issue: issue text is written by strangers, so it never lands in the queue; a person reads and approves the card first.

## Needs and produces
Needs a board in a trusted project with a git remote on GitHub, `gh` installed and signed in, the computer online, and a source with a label (the person adds sources in the board's ⋯ menu › Sources; `board_update` cannot set them). Produces cards and comments, written by oIDE. Sync state is kept on this computer, never in the board file.

## Feeds and is fed by
GitHub issues feed the board. Imported cards feed triage, a planning agent or the person, who approves them into the queue; Autopilot then builds them, and the pull request closes the issue. A card the person deleted does not come back.

## Cost
No plan quota: reading issues uses only `gh`. It runs after each background fetch round and on Sync now, at most once every 2 minutes per board, and backs off on gh errors (up to 2 hours). No agent, so no Max running slot (Settings › Agents › Max running, default 3, one limit across the computer) until someone starts an agent on a card.

## How to drive it
- `issues.status`: whether the board syncs (and why not), its last sync, and the cards whose issue changed.
- `issues.sync`: sync now (Sync now is not held by the back-off).
- `issues.refreshCard`: replace an imported card's body with the issue's text now; an approved card in the queue loses its approval, so tell the person.
- `board_read` shows the imported cards; `ui_open` opens a card for the person to read before approving.
