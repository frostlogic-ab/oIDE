---
id: wall
title: The Wall
summary: Every agent across every open project as a tile, with Needs you, Running and Review counts, inline answers and the Max running queue.
areas: [agents]
screens: [wall]
commands: [agents.list, agents.answerPermission, agents.archive, agents.unarchive, agents.listArchived, agents.compact]
tools: [agents_list, agent_read, prompts_list, prompt_answer, project_status, ui_open]
stations: []
guide: [screens/wall.md, agents-and-permissions.md]
---

# The Wall

## What it is
The Wall is oIDE's main screen: one tile per agent across every open project, a projects sidebar, filter chips All, Needs you, Running and Review with counts, Next that needs you, and Spawn agent. A tile shows project and branch, status (Running, Needs permission, Has a question, Turn ended, Waiting on a job, Ready for review, Paused by plan limit, Queued, Error), the context ring, a mode badge when the mode differs from the default (Bypass in red), subagent chips, and actions that fit its state: Allow once, Always in the project, Deny, an inline reply, Review diff, Open PR, Resume. A request too long for the tile has Show all in place of Allow once until its whole text is shown; on the Line, Y first opens the whole text.

The switch next to the title has three views: Tiles (the default), Line and Archived. The Line shows each agent as one short row in five columns by step: Queued, Working, Checking, Finished, Landed today. Finished is work that is not merged yet; only Verified work with nothing in its way has the blue check. It fits about thirty agents and shows where work piles up; a row's tooltip says what the agent does or asks, or why finished work cannot merge from the Line, and a click opens Focus. It also lists what merged today, how long each step usually takes (last 7 days) and how long finished work has waited. The river above the columns is as thick as the work in each step; hovering a status chip on it (running, failing checks, need permission, questions, stopped, plan limit, turn ended, in checks, in review; in Finished: CI fails, conflicts, being fixed, needs your review, not checked) lights up its agents, a click keeps them lit, Esc lets go.

Verified work in a project that lands on its own (Pull request or Merge into main) does not count as waiting for the person on the Line; its row says "lands on its own".

It is where the person sees the whole fleet at once and works the Needs you queue. Turn ended (it submitted nothing and asked nothing) is not in Needs you, nor is Waiting on a job (its turn ended, a command it started still runs in the background). It is the best answer to "what is going on" and "what needs me".

## When not to use it
- One agent in depth (transcript, diff, terminal): Focus.
- A finished diff to read and comment on: Review.
- Branches, sync and overlaps between worktrees: Source control.
- Artifact agents do not appear as tiles; they live in their artifact's Agent panel.

## Needs and produces
Needs open projects; with no agents it is empty. It produces nothing itself, but answers given here reach the exact pending request, and Archive moves finished agents to the Archived view (Unarchive brings one back when its session and worktree still exist).

## Feeds and is fed by
Fed by every way an agent starts: Spawn, `agents_start`, board cards, Autopilot, schedules. Feeds Focus, Review and the verification gate (Ready for review tiles show the gate's result, such as Verified or Gate failed).

## Cost
Agents that work take a slot of Settings › Agents › Max running (default 3, one limit for the whole computer across every account and CLI); the rest show as Queued, "Waiting for a free slot", and start in order as slots free. Agents with a question, waiting on a job, ready for review or whose turn ended hold no slot, so replying to them works at the cap. Changing Max running takes effect at once. A tile Paused by plan limit shows the reset time; oIDE never retries on its own, the person resumes.

## How to drive it
- `agents_list`: the live agents that need the person first, then the working ones, with status, project, branch, pending prompt and review. Idle ones are only counted: `all: true` lists them, `projectId` every agent of one project.
- `agents.list`: every live agent in one short line each (status, project, what it waits for).
- `project_status`: live state of a project when deciding what to do next.
- `agent_read`: one agent's status and last messages.
- `prompts_list` and `prompt_answer`: work through Needs you; an allow runs after the person's countdown, never approving the orchestrator itself. `agents.answerPermission` is the window's own path.
- `agents.compact`: compact an agent whose context ring is red, after the person confirms.
- `agents.archive`, `agents.unarchive`, `agents.listArchived`: tidy finished agents and bring one back.
- `ui_open` with the wall screen, or with an agent id to open it in Focus.
