---
id: autopilot
title: Autopilot and its readiness stations
summary: A board's queue becomes a line: oIDE starts an agent for each card a person approved, within the plan's limits, then the gate verifies and landing ships the work.
areas: [autopilot]
screens: [autopilot]
commands: [autopilot.status, autopilot.setEnabled, autopilot.pause, autopilot.checkMain, autopilot.triageAgain, autopilot.runs, autopilot.lineChanges, projects.trust, settings.update, artifacts.boardApprove]
tools: [project_status, board_read, board_update, oide_invoke, oide_commands, ui_open]
stations: [project, board, cards, checks, gate, human-paths, landing, merge, main-ci, accounts, limits]
guide: [agents-and-permissions.md, worktrees-and-review.md]
---

# Autopilot and its readiness stations

## What it is
Autopilot is a per-board switch, kept on this computer only and off by default. With it on, oIDE starts an agent for the next card a person approved into the board's queue column whenever there is room, with no click. Cards go by Priority, then position; blocked cards wait. With triage on (the default), the board's read-only triage agent first makes each approved card buildable and gives it a verdict: ready, or needs a person. Best for a backlog of well-specified cards the person wants built while they do something else. The Autopilot screen draws the whole line, from approval to shipped, and its past runs.

## When not to use it
- One task now: start one agent (Spawn, or `agents_start`) instead.
- Recurring work at set times: use a schedule.
- Cards without acceptance criteria or a project without checks: the gate can only guess; fix the Cards and Checks stations first, or build by hand.
- An untrusted project: Autopilot refuses it.

## Needs and produces
Needs a trusted project, a board with a queue and a done column, cards a person approved (an agent's move or edit never approves), and ideally declared, accepted checks. `project_status` reports each readiness station: project, board, cards, checks, gate, human-paths, landing, merge, main-ci, accounts, limits. Landing, merge and the reviewer may be off by choice and still count as ready. Produces builder agents in their own worktrees (never Bypass, capped at Auto), linked to their cards, which move to in progress.

## Feeds and is fed by
Planning (a planning agent, issue sync, the person) feeds the board; the person's approval feeds Autopilot; Autopilot feeds the verification gate, then landing and Usage › Flow. A red main holds new starts.

## Cost
Each card is a full agent run: setup, build, checks, maybe a reviewer and fix rounds, on the person's plan. Builders take Max running slots (Settings › Agents › Max running, default 3, one limit across the computer). The governor holds starts for: Pause, no free slot, a rate limit (plus 2 minutes), plan usage above the ceiling (80%), the daily cap (20 per board), 5 agents waiting for review, a failing main; at most one start per account per minute.

## How to drive it
- `autopilot.status`: what starts next and why it holds, per board.
- `autopilot.setEnabled`: switch a board on or off; goes through the countdown, and the first time per board the person answers a native dialog.
- `autopilot.pause`: pause or resume every board at once.
- `autopilot.checkMain`: re-run the failing check on main's tip to end a "main fails" hold.
- `autopilot.triageAgain`: restart triage after it stopped.
- `autopilot.runs`: past runs on the line, over a `range`, or over a `{ from, to }` window (the runs that began in it).
- `autopilot.lineChanges`: the line's setting changes, newest first (`{ at, setting, from, to, projectId? }`, typed values only). To check whether a change helped, compare equal spans on each side of its `at` (at most 30 days each, cut at now) with two `autopilot.runs` windows: medians per stage, send-backs per edge, merged runs. Fewer than 5 runs on a side is too few to judge; say so. The person sees the same on the Autopilot screen's Changes tab (`ui_open` the autopilot screen).
- `projects.trust` and `settings.update` fix the Project and Limits stations; `board_read` / `board_update` shape cards. Approval is the person's: only on their clear yes, through `artifacts.boardApprove` and its countdown.
- `ui_open` shows the person the autopilot screen or a station's Settings block.
