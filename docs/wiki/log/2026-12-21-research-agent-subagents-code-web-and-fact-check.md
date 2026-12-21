## [2026-12-21] build | Research agent subagents: code, web and fact-check researchers through --agents, with a real run

A research agent now gets `code-researcher`, `web-researcher` and `fact-checker` in `--agents` on every strategy
(`researchAgents` in `args.ts`; on a routed strategy the standard, standard and complex slots, otherwise no `model`),
and its contract gains the delegation lines only when they are offered. `subagentTiers` maps them to their slot.
A real run on CLI 2.1.333 (`record.mjs --research`, `real-research-subagents.jsonl`) showed the CLI accepts the
definitions with and without `model`, a subagent's Edit on a project file is refused by the path deny rule, and the
web asks of the lead and of a subagent reach the permission prompt tool in Edit automatically. Pages:
[research](../pages/research.md), [subagents](../pages/subagents.md), [cli-integration](../pages/cli-integration.md).
