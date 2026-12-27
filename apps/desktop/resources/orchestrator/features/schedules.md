---
id: schedules
title: Schedules: agents that start at set times
summary: A saved Spawn plus a time rule that starts an ordinary agent while oIDE is open, for recurring chores like weekly dependency bumps or a nightly lint fix.
areas: [schedules]
screens: [settings, spawn]
commands: [schedules.list, schedules.save, schedules.delete, schedules.setEnabled, schedules.runNow]
tools: [oide_invoke, oide_commands, ui_open, agents_list]
stations: []
guide: [using-oide.md]
---

# Schedules: agents that start at set times

## What it is
A schedule is a saved Spawn (project, goal, context, agent CLI, account, model strategy, techniques, extensions, mode) plus a time rule: daily at a time, on chosen weekdays at a time, or every N hours (1 to 168). At each due time oIDE starts an ordinary agent in a new worktree from main, on the person's own CLI and plan, with the usual review, gate and landing. Best for recurring, self-contained chores: bump dependencies every Monday, fix one lint rule a night. Schedules live on this computer only and are managed in Settings › Agents › Schedules, or created from Spawn with "Save as schedule…".

## When not to use it
- A one-off task: start one agent now.
- A backlog of different tasks: put them on a board and use Autopilot.
- Work that must run while oIDE is closed or the computer sleeps: missed times are skipped, never caught up. For always-on, oIDE can run in web mode on a server.
- Work needing Bypass: schedules refuse it.
- An untrusted project: refused.

## Needs and produces
Needs an open, trusted project and a goal that stands on its own (nobody will be watching when it starts). The first schedule switched on, on this computer, asks the person in a native dialog. Produces one agent per due time, linked to the schedule. A run is skipped while the previous run's agent is still on the Wall, and skipped with a reason when the limits still hold it 30 minutes after its time. The agent still asks for permissions in a mode that asks, and cannot start other agents.

## Feeds and is fed by
Spawn feeds a schedule (its saved spec). Each run feeds the verification gate, Review and landing like any agent. It shares the account governor with Autopilot, so a rate limit either one saw holds the other; it does not use Autopilot's account pool (each run uses the account saved with it).

## Cost
Each run is a full agent run on the person's plan and takes a Max running slot (Settings › Agents › Max running, default 3, one limit across the computer). Runs are held while there is no free slot, the account is rate-limited (or within 2 minutes of the reset), signed out, or above the plan usage ceiling. Prefer the least frequent rule that does the job.

## How to drive it
- `schedules.list`: every schedule, its next time, last run and any hold.
- `schedules.save`: create (no id) or update one; goes through the countdown or, the first time one is switched on, a native dialog for the person instead.
- `schedules.setEnabled`: switch one on (next time counts from now) or off; countdown.
- `schedules.runNow`: start its agent now, through the same checks; the next time does not move.
- `schedules.delete`: remove one; countdown.
- `ui_open` on Settings › Agents shows the person their schedules; `agents_list` (with `all: true`) finds a run's agent.
