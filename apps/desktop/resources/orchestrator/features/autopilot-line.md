---
id: autopilot-line
title: The Autopilot screen: the line from an approved card to a merge
summary: The line every Autopilot card goes through, who runs each stage, past runs per stage and per loop, live agents and the settings behind each stage; where to find the bottleneck and change how agents work.
areas: []
screens: [autopilot]
commands: [autopilot.runs, autopilot.lineChanges, autopilot.setEnabled, autopilot.pause, autopilot.status, settings.get, settings.update]
tools: [project_status, oide_invoke, ui_open, agent_read]
stations: []
guide: [agents-and-permissions.md#autopilot-agents-for-the-cards-you-approve]
---

# The Autopilot screen: the line from an approved card to a merge

## What it is
The Autopilot screen (in the rail, after Source control) draws the line an approved card goes through: Approved → Dispatch → Setup → Build → the gate (Checks, then Review) → Verified → Landing → Shipped, with Needs you beside the gate and Closed beside Shipped. Each stage says who runs it (the person, Autopilot, oIDE, a builder or a reviewer agent and its CLI) and the settings that shape it. Dashed arrows are the loops: the checks or the reviewer sending work back to Build, a hand-over to the person, a landing retry.

Under its heading it says whether Autopilot is on: each board with it on and its state (what starts next, or why it waits), Resume while paused, or the project's boards to open when it is off.

Over a range (7 days, 30 days, a year) it shows past runs: per stage how many reached it and their median time, shading where most time goes (the bottleneck), and per loop how often it was taken ("Sent back · 7"). The Runs tab lists the runs and traces one through the line. Live agents are markers on their stage. The Changes tab lists the line's setting changes and compares the runs before and after one. Each stage's inspector edits Settings' own rows in place.

Best for: finding the bottleneck ("Autopilot feels slow", "cards keep bouncing between the reviewer and the builder"), changing how agents operate and checking whether it helped.

## When not to use it
- No Autopilot runs yet: start with the board's readiness (the `autopilot` feature, `project_status` stations) and switch Autopilot on first.
- One agent's problem (stuck, a wrong diff, a question): Focus or Review on that agent.
- How Autopilot works: answer from the guide; open the screen only if asked.

## Needs and produces
Needs runs: every branch agent records its trail in `flow_events` on this computer (approval, start, submit, send-backs, gate, merge). Without them the line shows no numbers. Produces changed settings (those of Settings › Agents and Techniques), each recorded as a timed line change to compare.

## Feeds and is fed by
Fed by boards with Autopilot on (their approved cards become runs), the verification gate (checks, reviewer, send-backs) and landing (merges, retries). It feeds back the settings Autopilot (usage ceiling, starts per day, review limit, accounts, budget), the gate (checks, reviewer and its CLI, send back at most) and landing (how work lands, keep current) use for every later run.

## Cost
Reading is free: no plan usage. A change affects every later run on the boards it covers: a stricter gate means more rounds and plan usage per card; a looser one lets more reach the person or land unchecked.

## How to drive it
- `project_status`: its `line` part (projects with Autopilot runs in the last 7 days) gives runs, merged, open, the median lead time, `mostTime` (the stage with the most time, its share and median), send-backs by step (checks, review, conflicts, not recorded), the loops taken, and live agents per stage. Start there; `autopilot.runs` counts the same.
- `autopilot.runs` (with `oide_invoke`): the full answer over a `range`, a project and `startedBy` (`autopilot` or `any`), or over a `{ from, to }` window: per stage runs, median and 90th percentile; per edge how often it was taken; each run with its steps, `msByNode`, `sentBack` and `rounds`. `dispatch` (also per run) says why cards waited to start: `ms` and `runs` per reason, and `unrecordedMs` with no reason (older runs, short gaps). Reasons: `blocked` (a card in Blocked by is not done), `no_slot` and `gate_reserve` (no running slot), `paused`, `off` (Autopilot off for the board), `closed` (oIDE closed or the computer asleep), `usage_ceiling`, `rate_limited`, `signed_out`, `daily_cap`, `review_wip`, `main_failing`, `triaging`, `needs_person` (triage sent it back), `untrusted`. When Dispatch takes the most time, name the largest reason and its fix: the blocker chain, one setting, or keeping oIDE open. Drive mode opens the screen on the same numbers. "The last card the reviewer sent back twice": the newest run with `sentBack.review` of 2 or more.
- `autopilot.lineChanges`: the line's setting changes, newest first. To judge one, compare two `autopilot.runs` windows of equal span on each side of its `at` (at most 30 days each, cut at now); under 5 runs on a side is too few: say so.
- `settings.get` and `settings.update`: read and change a stage's settings. `lineStageOfSetting` places each on its stage: Dispatch `agents.autopilot.usageCeiling`, `startsPerDay`, `reviewWip`, `gateReserve`, `holdWhileMainFails`, `triage`, `pool`; Build `spawn.defaultProvider`, `agents.autopilot.maxTokens`, `maxHours`, a project's `agents.autopilot.models`, `extensions`; Checks `agents.verification.checks`, `rerunFailedChecks`, `rerunOnlyFailed`, a project's `gateBatch`; Review `agents.verification.reviewer`, `reviewWhileChecking`, `reviewerCli`, `reviewerOrder`; the send-back edge `agents.verification.maxRounds`; Needs you `permissions.humanPaths`; Landing `agents.landing.keepCurrent`, `autoFixPrs` (under `agents`), a project's `agents.landing.mode`, `localMerge`, `batch`, `autoMerge`, `keepBoth`, `agents.autopilot.fixMain`. Drive mode opens that stage and pulses the row on its own (no `ui_open` needed).
- `autopilot.status`, `autopilot.setEnabled` (a board on or off, through its countdown) and `autopilot.pause` (every board).
- `ui_open { target: 'autopilot', node?, edge?, runId?, range?, tab?, projectId? }`: show a stage, a send-back edge (`checks-build`, `review-build`) or one run (`runId`, an agent id from `autopilot.runs`; opens traced on the Runs tab). `tab` is `overview` or `runs`; `range` is `7d`, `30d` or `1y`, and must cover the run. `agent_read` reads a run's agent.
- Say out loud, and wait for a yes, before: switching the checks or the reviewer off, letting work land on its own (Merge into main, forge auto-merge), or raising the usage ceiling. Propose one change at a time, so a compare can tell whether it helped.
