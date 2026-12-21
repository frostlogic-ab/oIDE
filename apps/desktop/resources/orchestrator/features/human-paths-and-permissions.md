---
id: human-paths-and-permissions
title: Human paths, permission rules, trust and Needs you prompts
summary: What agents may do without asking (project rules, defaults, trust), which paths always need a person before work lands, and how to answer the prompts agents raise.
areas: [settings]
screens: [settings, wall, focus]
commands: [settings.projectPermissions, settings.saveProjectPermissions, settings.humanPaths, settings.saveProjectConfig, settings.update, projects.trust]
tools: [prompts_list, prompt_answer, oide_invoke, ui_open]
stations: [project, human-paths]
guide: [agents-and-permissions.md, security-model.md]
---

# Human paths, permission rules, trust and Needs you prompts

## What it is
Three guard rails decide how far agents go on their own. **Permission rules** (Settings › Permissions): defaults for editing files, shell commands and network (allow, ask or block), and per-project always-allowed and always-denied rules in the CLI's own syntax, saved in the project's .oide/permissions.json. **Trust** (Settings › Projects): an untrusted project ignores its .oide/setup command, its allow rules, its project MCP servers and extensions; deny and ask rules still apply. **Human paths**: patterns that always need a person. Built-ins (.oide, .claude, .mcp.json, .agents, .github/workflows, lockfiles and package-manager files) plus a global list and a project list, add-only. Work that touches one never ends Verified or lands on its own. A package.json change counts only when it can run code or weaken the checks.

**Needs you** is what agents raise: a permission prompt, a question, a plan, or a request to start an agent. Each waits until someone answers; pending prompts are denied when oIDE quits.

## When not to use it
- To stop one agent once: deny its prompt, do not add a deny rule.
- To speed up one agent: Allow once is enough; save an Always rule only for commands the whole project repeats (a test command).
- Do not trust a project the person does not know (a fresh clone of someone else's code) just to unblock Autopilot.

## Needs and produces
Rules need a project; project rules and the project's human-path list need a trusted one. Rules produce fewer prompts for future agents; human paths produce a "needs a person" mark in Review instead of Verified. Trust turns on the project's own setup, allow rules and MCP servers.

## Feeds and is fed by
Rules and trust feed every agent's launch. Trust is the Project station and human paths the Human paths station of Autopilot readiness. Human paths feed the verification gate and landing (they hold work for a person). Agents feed Needs you; answering them unblocks the agent.

## Cost
No plan quota. An agent waiting on a prompt holds its Max running slot (Settings › Agents › Max running, default 3, one limit across the computer), so unanswered prompts slow the whole computer. Each Allow costs the countdown (default 5 seconds).

## How to drive it
- `prompts_list`: every pending prompt and question of other agents, oldest first, with how long each waited.
- `prompt_answer`: deny goes at once; allow and always run the countdown the person can cancel; a question needs answers keyed by its exact text. Say what you are allowing first.
- Your own permission prompts are never listed: the person answers them.
- `settings.projectPermissions` / `settings.saveProjectPermissions`: read or save a project's rules (countdown).
- `settings.humanPaths`: the three lists; `settings.saveProjectConfig` saves the project list, `settings.update` the global list.
- `projects.trust`: trusting runs the countdown; untrusting runs at once.
