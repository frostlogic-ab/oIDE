---
id: setup
title: First-run setup
summary: Six steps that lead a new person to working agents - how they work, agent CLIs, voice, suggested settings, the Vault, a first project. Each can be skipped. You can read and save their answers, not open the screen.
areas: [setup]
screens: [setup]
commands: [setup.get, setup.update, settings.get]
tools: [oide_invoke, ui_open]
stations: []
guide: []
---

# First-run setup

## What it is
A screen that fills the window, with six steps in any order: How you work (which subscriptions they have, how agents should work, how work should land, what matters more), Agents (install and sign in to an agent CLI), Voice (you, and talking to you), Suggested settings, Vault and First project. Then Ready says what works. Every step has Skip this step, and Skip setup leaves from any of them. A skipped step is no error.

A step is done when it is really so in oIDE, wherever it was set: a CLI that can run agents, voice that works or the choice to type, a Vault, a project. Only the questions and the suggestions count as done once the person went through them.

## When not to use it
- Nothing in oIDE opens the screen yet, and `ui_open` does not know it. Do not send the person there; open the place that does the same thing (below).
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
- To help with a step, use its own place: `ui_open` on Settings › Claude Code, Codex or Antigravity for a CLI and its sign-in, on Settings › Orchestrator for voice, on the Vault, or on Agents for a new project.
