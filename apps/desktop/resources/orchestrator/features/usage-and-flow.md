---
id: usage-and-flow
title: Usage, plan burn and Flow
summary: Measured locally - tokens and sessions over time, per project, model and subscription, and Flow - what the agents' work produced (lead time, first-pass yield, merges) and where the time went.
areas: [usage]
screens: [usage]
commands: [usage.summary, usage.stats, usage.subscriptions, usage.boardFlow, accounts.usage, autopilot.runs]
tools: [oide_invoke, ui_open]
stations: []
guide: []
---

# Usage, plan burn and Flow

## What it is
The Usage screen (status bar › Tokens today; on a phone More › Status › Open Usage) shows how the person works with oIDE over the last 7 days, 30 days or year: tokens and agent sessions per day, by project and by model, the token mix (input, output, cache), when sessions start, and facts such as peak hour, typical session length and share in worktrees. **Per subscription** sets one subscription's tokens per active hour against its plan-window burn. **Flow** measures output, not consumption: lead time from a person's approval (or an agent's start) to a merge, working time, waiting for you, first-pass yield, fix rounds, outcomes, flaky checks, tokens per merged change, and where the time went per project. A board's header shows its own flow line: cards merged in the last 30 days and their median lead time. Everything is measured on this computer and never sent.

## When not to use it
- "Can I start more agents right now?": read live plan usage per account (`accounts.usage`), not history.
- "What is Autopilot doing?": use Autopilot's status, or its past runs on the line (`autopilot.runs`) for stage-by-stage history.
- "What did this agent do?": read the agent, not the totals.
- Percentages of plan usage exist only when the CLI reported them; never estimate them.

## Needs and produces
Needs agents to have run; Flow needs merges, gate results or card approvals in the range (each number is left out when there is no data for it). Produces numbers only; it changes nothing.

## Feeds and is fed by
Agents, the verification gate, Autopilot starts and merges feed it. It feeds the person's decisions: whether they are the bottleneck ("Waiting for you"), whether checks are flaky, whether Max running or the usage ceiling should change, whether cards are too big (low first-pass yield, many fix rounds).

## Cost
Free: no plan quota, no Max running slot (Settings › Agents › Max running, default 3, one limit across the computer), no network.

## How to drive it
- `usage.summary`: right now - sessions, worktrees, active subagents, open projects, tokens today, the rate-limit reset.
- `usage.stats`: the Usage screen's numbers for a range, Flow included.
- `usage.subscriptions`: one subscription's tokens and plan-window burn per active hour.
- `usage.boardFlow`: one board's merges in 30 days and median lead time.
- Summarise in one or two spoken sentences (the number that answers the question), and offer `ui_open` on the usage screen for the rest.
