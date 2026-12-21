---
id: accounts-and-limits
title: Accounts, plan usage and Max running
summary: Several Claude Code sign-ins on one computer, the plan usage each reports, the one Max running limit for the whole computer, and which accounts Autopilot may start on.
areas: [accounts]
screens: [settings, spawn]
commands: [accounts.add, accounts.rename, accounts.remove, accounts.usage, settings.update, settings.get]
tools: [oide_invoke, ui_open, project_status, agents_list]
stations: [accounts, limits]
guide: [getting-started.md, agents-and-permissions.md]
---

# Accounts, plan usage and Max running

## What it is
oIDE runs agents on the person's own plans. Besides the CLI's default sign-in, the person can add up to 16 extra Claude Code accounts (for example a work seat and a personal plan), each a separate sign-in folder; Spawn shows an Account picker once there are two. Codex and Antigravity have one sign-in each, in their own CLI. Plan usage (session and week windows, reset times, rate limits) comes only from what the CLI reports while agents run; an account with nothing running keeps its last values. **Max running** (Settings › Agents, 1 to 32, default 3) is one limit for the whole computer, across every account and CLI: agents beyond it wait in a queue. Autopilot's account pool (Spawn's default, round robin or least usage) says which sign-ins Autopilot may start on.

## When not to use it
- Signing in is never the orchestrator's: the person signs in, in a terminal running the CLI's own login (`claude`, `codex login`, `agy`). Show them the place with `ui_open` and wait. Never ask for, read or repeat a password, token or key.
- A rate limit is not fixed by switching accounts on its own: oIDE never fails over automatically. Suggest another account only if the person wants it.
- More accounts do not raise Max running: two accounts with Max running 5 still run at most 5 agents.

## Needs and produces
Adding an account needs only a label; the account is useless until the person signs in to it. Removing one is refused while agents on the Wall use it, and keeps its folder on disk (oIDE never deletes credentials). Produces per-account usage the status bar, Spawn and the Autopilot governor read.

## Feeds and is fed by
Running agents feed usage. Usage feeds Spawn's account picker, the Autopilot and schedule governor (usage ceiling, rate limit plus 2 minutes, signed out, free slot), the Accounts and Limits readiness stations and the Usage screen. Max running gates every agent start, from Spawn, Autopilot, schedules or `agents_start`; the orchestrator itself takes no slot.

## Cost
Plan quota is the person's: every agent spends its account's session and week windows. When the CLI reports a rate limit, the agent shows "Paused by plan limit" with the reset time and oIDE never retries in a loop; the person resumes it. Raising Max running uses the plan faster and makes rate limits likelier.

## How to drive it
- `accounts.usage`: plan usage, sign-in state and tokens today per account; check it before starting many agents.
- `accounts.add`: add a labelled account, then show the person where to sign in.
- `accounts.rename`: rename one.
- `accounts.remove`: forget one (countdown; suggest the person runs /logout in its terminal first).
- `settings.get` / `settings.update`: Max running, the default account for new agents, Autopilot's pool and pick, the usage ceiling (countdown for changes).
- `agents_list` shows what is running and queued against the limit.
