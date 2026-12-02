## [2026-12-02] decision | Budget per card for unattended work

Autopilot's governor limited starts only; one started card could use the plan without a ceiling. Each
unattended card (Autopilot, schedules; agents started by hand only with an option on) now has a budget:
`agents.autopilot.maxTokens` (2M: the builder's and its reviewers' input, output and cache writes from
`usage_samples`; cache reads not counted) and `maxHours` of working time (3). Over either at a turn end,
the turn finishes, the gate stops, the builder is paused and handed over under Needs you with "Over its
budget: 2.1M tokens / 3 h"; Continue (from the window only) gives one more budget. Spend shows on the Wall
tile tooltips, Focus and Review; Usage › Flow gains "Hit their budget" (flow event `budget_hit`, migration
9); telemetry `autopilot_budget_hit { kind }`.

ADR: amendment 2026-12-02 of [ADR 0039](../../adr/0039-autopilot-dispatch.md). Pages:
[autopilot](../pages/autopilot.md#budget-per-card), [constraints](../pages/constraints.md) (rule 6),
[telemetry](../pages/telemetry.md).
