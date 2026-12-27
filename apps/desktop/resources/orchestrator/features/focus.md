---
id: focus
title: The Focus screen
summary: One agent in depth: its transcript, subagents, permission prompt, composer, diff, plan and a terminal in its worktree.
areas: [agents]
screens: [focus]
commands: [agents.events, agents.send, agents.setMode, agents.pause, agents.resume, agents.stop, agents.compact, agents.stopSubagent, agents.stopBackgroundCommand, agents.rename]
tools: [ui_open, agent_read, agent_send, prompts_list, prompt_answer]
stations: []
guide: [screens/focus.md, agents-and-permissions.md]
---

# The Focus screen

## What it is
Focus shows one agent in depth. On the left, the other agents, one line each, grouped as Needs you, Finished, Working, Checking and Queued with counts. In the middle, the header (project, worktree, permission mode, model, running time, context ring, Raw terminal, Pause or Resume, Stop), the transcript (messages, grouped tool calls with inline diffs, subagent cards, turn results, rate limits), the pinned permission prompt and the composer (slash commands, attach an artifact, sketch). On the right, the Inspector: Plan (todo list, changed files), Subagents, Changes (the diff, with a link to Review), Artifacts and a Terminal in the agent's worktree. Extensions can add tabs such as Browser preview.

On a phone the header has one button for the state (Stop, Resume, Review, Unarchive) and More (···) with the rest: Find in transcript, Inspector, the pull request, Pause, Compact, Rename, Archive and the copy items. The ··· under a message copies it or puts it in the composer.

It is best when the person wants to watch or steer one agent closely: follow its reasoning, see exactly what a subagent did, read a failing command's output, or work in its worktree's terminal.

## When not to use it
- An overview of many agents, or what needs the person next: the Wall.
- Reading and commenting on a finished diff: the Review screen.
- Just asking what an agent is doing: `agent_read` answers without moving the window.
- An artifact agent's conversation lives in its artifact's Agent panel, not here.

## Needs and produces
Needs an agent (live or archived; archived ones open read-only). Produces nothing by itself; what the person does here (messages, mode changes, stops, answers) changes the agent.

## Feeds and is fed by
Fed by the Wall (a tile, a subagent chip), the command bar and `ui_open`. Feeds Review through Changes, and the agent itself through the composer and the prompt.

## Cost
Viewing costs nothing. A message to an idle agent wakes it, which takes a Max running slot (Settings › Agents › Max running, default 3, one limit for the whole computer) or queues, and spends plan quota. Compacting frees context and is always confirmed first.

## How to drive it
- `ui_open` with an agent id: open that agent in Focus for the person.
- `agent_read` or `agents.events`: read the agent's status and recent transcript.
- `agent_send` or `agents.send`: write to the agent as the person.
- `prompts_list` and `prompt_answer`: answer its pending permission prompt or question.
- `agents.setMode`: switch its permission mode (Bypass waits for confirmation).
- `agents.pause`, `agents.resume`, `agents.stop`: pause, continue or stop its turn.
- `agents.compact`: the CLI's /compact, after the person confirms.
- `agents.stopSubagent`: stop one subagent at its next tool call that needs a permission.
- `agents.stopBackgroundCommand`: stop one command it left running in the background, not the agent; asks first.
- `agents.rename`: give the agent a clearer title.
