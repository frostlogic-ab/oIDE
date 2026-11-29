# ADR 0024: Max running applies per Claude Code account

- Status: accepted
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
