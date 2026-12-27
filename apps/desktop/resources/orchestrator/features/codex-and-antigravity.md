---
id: codex-and-antigravity
title: Codex, Antigravity and the agent CLIs
summary: Run agents on OpenAI's Codex CLI or Google's Antigravity CLI next to Claude Code, each the person's own CLI and sign-in, under the same rules and Max running.
areas: [providers, cli]
screens: [spawn, settings]
commands: [providers.detect, cli.detect, providers.openSignIn, cli.openSignIn, agents.spawn]
tools: [oide_invoke, ui_open, agents_start]
stations: [accounts]
guide: [getting-started.md, screens/spawn.md]
---

# Codex, Antigravity and the agent CLIs

## What it is
oIDE drives agent CLIs the person installed and signed in to themselves: Claude Code (`claude`, the default), OpenAI's Codex (`codex`, over its own app-server protocol) and Google's Antigravity (`agy`, over the Agent Client Protocol). Once Codex or Antigravity is found (and Codex is not signed out), Spawn shows an Agent CLI picker. Their agents work like Claude Code agents: their own worktree, oIDE's permission prompts, submit for review, the verification gate, Review, artifacts and board tools. Settings › Agents › Agent CLI for new agents sets the default. Codex and Antigravity can also be the reviewer that checks another CLI's work.

Use another CLI when the person asks for it, wants a second vendor's opinion on the same task (parallel agents on different CLIs), or their Claude plan is near its limit and they have quota elsewhere.

## When not to use it
- Work in the project folder: Codex and Antigravity agents always use a worktree.
- Presets, routed or separate subagent models, effort control, custom models and several Claude Code accounts are Claude Code only.
- A CLI that is missing or signed out: do not try to start agents on it; show the person its Settings page, which has the vendor's install command and page when the CLI is missing. oIDE does not install it.

## Needs and produces
Needs the CLI installed and signed in by the person in the CLI itself: `codex login` for Codex, `agy` (Google sign-in on its first run) for Antigravity, `claude` or `/login` for Claude Code. oIDE never signs in for them and never reads their credentials. Models come from the CLI's own list (`agy models`, `codex debug models`) or its default. Bypass needs that CLI's own Settings › Allow Bypass, off by default for Codex and Antigravity. Produces ordinary agents on that CLI.

## Feeds and is fed by
Fed by Spawn, Autopilot and schedules (Settings › Agents › Agent CLI for new agents), and `agents_start`, which starts agents on the same CLI as the caller. The Accounts station of Autopilot readiness says which agent CLIs and Claude Code accounts Autopilot starts on. Feeds the Wall, the verification gate (including a cross-vendor reviewer) and Review.

## Cost
Every agent on any CLI takes a slot of the same Settings › Agents › Max running (default 3, one limit for the whole computer across every account and CLI). Each spends its own vendor's plan; Codex's usage windows show in Settings › Codex and the status bar. oIDE never retries in a loop on a rate limit.

## How to drive it
- `providers.detect`: is a CLI (claude, antigravity, codex) found, which version, signed in or not; `refresh` detects again.
- `cli.detect`: the same for Claude Code alone.
- `agents.spawn`: start an agent with the CLI and its model chosen.
- `providers.openSignIn` and `cli.openSignIn` are refused to you: sign-in happens only in the CLI's own terminal. Use `ui_open` on the Settings section for that CLI so the person signs in there.
