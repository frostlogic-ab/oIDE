---
id: single-agent
title: One agent and its modes
summary: One agent on one task in its own worktree, with a permission mode that sets how often it asks; the lightest way to get work done.
areas: [agents]
screens: [wall, focus]
commands: [agents.spawn, agents.setMode, agents.send, agents.stop, agents.pause, agents.resume, agents.list, agents.answerPermission, agents.archive, agents.remove]
tools: [agents_start, agents_list, agent_send, agent_read, prompts_list, prompt_answer, oide_invoke]
stations: []
guide: [agents-and-permissions.md]
---

# One agent and its modes

## What it is
An agent is the person's own, unmodified agent CLI (Claude Code by default) that oIDE starts in its own git worktree. It works, asks for permissions and questions, and ends by submitting its work for review. One agent on one clear task is the lightest workflow and the right default for most requests: a bug fix, a small feature, a refactor.

Its permission mode sets how often it asks:
- Manual (`default`): asks before edits and commands.
- Edit automatically (`acceptEdits`): edits without asking, still asks for commands.
- Plan (`plan`): plans first and changes nothing.
- Auto (`auto`): the CLI's own auto mode, oIDE's default. Its classifier may block an action; the agent then says so and the person can retry it in Manual.
- Bypass (`bypassPermissions`): no prompts at all. Only when Settings › Allow Bypass is on, and never for agents started by agents, Autopilot, schedules, reviewers or the orchestrator's own `agents_start`. Never pick it on your own.

## When not to use it
- The same task tried several ways: Spawn with parallel attempts.
- Approved cards that should start without a click each: a board with Autopilot.
- A design, doc or board to change: an artifact agent (`artifact_agent_start`).
- A question that needs no edits: Plan mode, or ask an existing agent.

## Needs and produces
Needs an open project and an installed, signed-in CLI. Produces a branch `oide/<slug>` in its own worktree, a diff, a transcript and, on submit, a review summary.

## Feeds and is fed by
Fed by Spawn, a board card, Autopilot, a schedule, or `agents_start`. Its submit feeds the verification gate, then Review and landing. Its permission prompts and questions show on the Wall as Needs you. A turn that ends without a submit or a question shows as Turn ended: nothing waits on the person, so read its last message before you say anything. When a command it started (a publish, a build, a dev server) still runs in the background, it shows as Waiting on a job instead: still busy, asks nothing. Its CLI wakes it when the command ends; you are told only if it does not.

## Cost
Each running agent takes one slot of Settings › Agents › Max running (default 3, one limit for the whole computer across every account and CLI); beyond that it waits as Queued. An idle agent (has a question, turn ended, waiting on a job, ready for review) holds no slot. It spends the person's plan quota; when the plan limit hits, it shows the reset time and oIDE never retries on its own.

## How to drive it
- `agents_start`: start one ordinary agent in a new worktree; oIDE asks the person first; mode at most Auto.
- `agents.spawn`: the full Spawn input (project, CLI, model, mode, Work in).
- `agents.setMode`: change the mode; Bypass waits for the person's confirmation.
- `agent_send` or `agents.send`: a message as the person; an idle agent wakes (it may queue).
- `agent_read`: status, pending prompt, review summary, last messages. `agents_list` finds an agent (idle ones with `all: true` or `projectId`).
- `prompts_list` and `prompt_answer`: answer pending prompts (an allow waits for the person's countdown); `agents.answerPermission` is the window's path.
- `agents.stop`: stop the running turn; the agent stays and can be messaged again.
- `agents.pause` and `agents.resume`: stop the process (pending prompts are denied), then continue the same session.
- `agents.archive`, `agents.remove`: clear finished agents (confirmed).
