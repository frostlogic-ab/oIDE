---
id: spawn
title: The Spawn screen
summary: Start one agent or several at once with a chosen project, agent CLI, model preset, mode, techniques and where it works (a new worktree or the project folder).
areas: [agents]
screens: [spawn]
commands: [agents.spawn, agents.goal, agents.setGoal, agents.list]
tools: [oide_invoke, agents_start, ui_open, agents_list]
stations: []
guide: [screens/spawn.md, agents-and-permissions.md, worktrees-and-review.md]
---

# The Spawn screen

## What it is
Spawn is the dialog over the Wall that starts agents with every choice spelled out: goal, context (artifacts, project files, https URLs), project, agent CLI (Claude Code, and Antigravity or Codex once found), Work in, permission mode, model preset, techniques, extension tools and parallel attempts (1 to 6). Use it when those choices matter, or to compare several agents on the same goal.

- Work in: a new worktree from main (default), a new worktree from the current branch, or the project folder directly. The project folder means one agent at a time, in the person's own checkout.
- Model presets: Cheap (Sonnet leads, Haiku subagents), Balanced (Opus leads and routes subagents by task size), Quality (Opus everywhere, maximum effort), or Custom.
- Techniques: extra instructions such as Adversarial review or Quality gates must pass, off by default, each placed in the first message or the system prompt.
- Save as schedule turns the same form into a timed run (never Bypass, always a new worktree from main).

## When not to use it
- One plain task where defaults are fine: `agents_start` is lighter.
- Work on a design, doc or board: an artifact agent (`artifact_agent_start`); Spawn refuses artifact agents.
- Many approved cards in a row: Autopilot on the board starts them for you.
- Parallel attempts in the project folder are refused; more than one attempt needs worktrees.

## Needs and produces
Needs an open project and a CLI that is installed and not signed out; otherwise a notice at the top says what is wrong and how to fix it, and Spawn agent leads there. Controls the installed CLI does not support are hidden (unknown modes, effort, routed subagents). Bypass is offered only when that CLI's Settings › Allow Bypass is on. Antigravity and Codex agents never work in the project folder. Produces one Queued agent per attempt, each in its own worktree and on its own branch, highlighted on the Wall.

## Feeds and is fed by
Fed by Artifacts › Give to an agent, Files › Ask an agent about this, Review › Hand conflicts to a new agent, a board card's Start an agent, and Run again (which prefills the old goal). Feeds the Wall, Focus, and later the verification gate and Review.

## Cost
Each attempt is a full agent: one Max running slot while it works (Settings › Agents › Max running, default 3, one limit for the whole computer) and its own plan quota; the rest wait as Queued. Quality spends the most quota, Cheap the least.

## How to drive it
- `agents.spawn`: start agents from a full spec (goal, project, CLI, Work in, mode, strategy, techniques, attempts); a Bypass spawn waits for the person's confirmation.
- `agents_start`: the quick path for one agent with defaults (mode at most Auto, never Bypass).
- `agents.goal`: an agent's original goal and project.
- `agents.setGoal`: edit the goal of an agent still Queued and not started.
- `agents_list`: the new agents' status (`all: true` when a turn has already ended).
- `ui_open` with the spawn screen: show the person the dialog to fill in themselves.
