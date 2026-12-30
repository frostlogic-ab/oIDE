---
id: setup
title: First-run setup
summary: Six steps that lead a new person to working agents - how they work, agent CLIs, voice, suggested settings, the Vault, a first project. Each can be skipped. You can open it, and read and save their answers.
areas: [setup]
screens: [setup]
commands: [setup.get, setup.update, settings.get, cli.detect, providers.detect, voiceSetup.status, projects.list]
tools: [oide_invoke, ui_open, project_status]
stations: []
guide: [getting-started.md]
---

# First-run setup

## What it is
A screen that fills the window, with six steps in any order: How you work (which subscriptions they have, how agents should work, how work should land, what matters more), Agents (install and sign in to an agent CLI), Voice (you, and talking to you), Suggested settings, Vault and First project. Then Ready says what works. Every step has Skip this step, and Skip setup leaves from any of them. A skipped step is no error.

A step is done when it is really so in oIDE, wherever it was set: a CLI that can run agents, voice that works or the choice to type, a Vault, a project. Only the questions and the suggestions count as done once the person went through them.

Settings › Setup is the way back at any time: the six steps with what is done, how far each project's own setup list is, and whether unfinished setup shows in the status bar. That is a small tab, "Setup, 2 of 6 done", after they left setup with steps open: a click goes on, × hides it. Set up oIDE in the command bar opens setup too.

## When not to use it
- For one thing the person asks for (a sign-in, a voice, a Vault), open the place that does it (below), not the whole of setup.
- Do not take an answer for a setting: it changes nothing. What oIDE does now is in `settings.get`.
- Do not press someone who skipped a step to do it. Name it once, when what they ask for needs it.

## Needs and produces
Needs nothing. Produces answers, which only make suggestions, and a record of the steps gone through.

## Feeds and is fed by
It reads the settings, the agent CLIs, voice, the Vault and the projects. What it leads to are their own features: accounts, projects, the Vault, Autopilot.

## Cost
No plan quota.

## How to drive it
- `setup.get`: the answers, the steps gone through and whether the person left setup. Useful before you advise someone new: `answers.work` is `auto` (agents on their own, from a board), `many` (several side by side) or `one` (one at a time, with them). An answer that is missing was not given.
- `setup.update` { answers } when the person tells you such an answer and wants it kept, or { tabShown } for whether unfinished setup shows in the status bar. Leave `visited` and `left` to the screen.
- `ui_open` { target: `screen`, id: `setup` } opens setup on the first step that is not done, when they want to be led through it or to go on with it. `ui_open` { target: `settings`, section: `first-run` } opens Settings › Setup, when they ask what is still to set up or want another step.
- "Set up oIDE": `ui_open` setup and stop there. The person goes through it; the steps say what they need. Do not answer the questions or press on for them.
- "What is left to set up?": answer first, from what is really there. A usable CLI: `cli.detect` (Claude Code) and `providers.detect` (Codex, Antigravity); a sign-in it does not know is no problem. Voice: `settings.get` with the path 'orchestrator' and `voiceSetup.status`, or `voice` is `type` in `setup.get`. A project: `projects.list`. The questions and the suggestions: `answers` and `visited` in `setup.get`. You cannot see whether there is a Vault. Name what is open in one sentence, say that it can wait, and open Settings › Setup, which shows all six with the Vault.
- "Make this project ready for Autopilot" is about the project's own setup list, not this: see projects.
- To help with one step, use its own place: `ui_open` on Settings › Claude Code, Codex or Antigravity for a CLI and its sign-in, on Settings › Orchestrator for voice, on the Vault, or on Agents for a new project.
