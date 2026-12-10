# ADR 0024: Max running applies per Claude Code account

- Status: superseded by the amendment of 2026-12-10 (Max running is one limit for the whole computer)
- Date: 2026-11-29
- Departs from: ADR 0021, which kept "Max running" global across accounts

## Context
Settings › Agents › Max running exists to respect plan limits (hard rule 6). Each Claude Code
account (ADR 0021) is its own plan with its own limits, yet the supervisor counted every running
agent against one shared cap. With two accounts and Max running 3, only 3 agents ran in total, so
adding a second plan bought no extra parallelism, and an agent queued for a busy account held back
an agent behind it on an idle one.

## Decision
- The cap is per account. `Supervisor.runningCount(account)` counts slots held by agents whose
  `spec.accountId` is that account (no `accountId` = the default account). Two accounts with Max
  running 3 run up to 6 agents: 3 on each.
- `pump()` walks the whole queue in order and starts each agent whose account has a free slot; an
  agent waiting for a full account is skipped, not a barrier. Order is kept within each account.
- `wake()` (a reply to an idle, live agent) delivers at once when its account has a free slot and no
  agent on that account is queued ahead.
- The setting stays one number (1 to 32), applied to each account. A per-account value can come
  later if people need different caps for different plans.

## Consequences
- Rule 6 still holds per configured account: no account ever runs more than Max running agents, and oIDE still
  never moves an agent to another account or retries a rate-limited agent elsewhere.
- The cap is counted per configured account (config folder), not per Claude login: oIDE never
  reads who is signed in (hard rule 3). If someone signs the same Claude login into two accounts,
  that plan can run twice the cap; that is their choice, like running two copies of oIDE.
- Total agents running at once can be Max running × number of accounts, so the machine load grows
  with each account added.
- The Settings description and the queued tile say "per Claude Code account" (the tile only once a
  second account exists).

## Amendment (2026-12-10): one limit for the whole computer
Per-account slots multiplied with every account added: with Autopilot's account pool (ADR 0039 amendment
2026-12-09) set to round robin or least usage, Max running 5 and two subscriptions ran 10 agents at once. Max running
was meant as how many sessions this computer can hold, not a limit per subscription.

- Max running is one limit for the whole computer: `Supervisor.runningCount()` (no account) counts every agent
  holding a running slot, on every Claude Code account, Codex and Antigravity. Artifact agents still hold no slot
  (ADR 0017 amendment 2026-12-07). `runningCount(account)` still counts one account, for display and tests.
- `pump()` starts queued agents first come, first served while that total is under the limit; `wake()` delivers a
  reply at once only when the total is under the limit and nobody is queued ahead, on any account.
- The governor's `no_slot` (Autopilot, Schedules) holds every start once the total is reached, or while any agent
  is queued for a slot, whichever pool member the start would use. The other account lines (rate limit, signed out,
  usage ceiling) and Autopilot's pace stay per account.
- Raising the limit starts queued agents at once; lowering it stops no running agent (unchanged).
- Rule 6 holds more strictly: no account, and no computer, ever runs more than Max running agents.
