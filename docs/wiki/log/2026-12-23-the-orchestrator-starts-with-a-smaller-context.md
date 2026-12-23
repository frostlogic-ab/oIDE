## [2026-12-23] build | The orchestrator starts with a smaller context

A fresh orchestrator session read 43,329 tokens before the person said anything; it now reads 30,655 (the CLI's own
`/context`, Claude Code 2.1.354). Its launch passes `--tools` with the seven built-in tools it relies on
(`ORCHESTRATOR_TOOLS_BUILTIN`), the contract says each rule once and has a size limit in its test, the descriptions of its
own tools are shorter, and the detail on native pickers moved to the feature file. The person's own skills and agents stay
on. The new manual check `orchestrator-context-real.spec.ts` prints the breakdown and checks tool search, permission
prompts and the lookup subagent on the real CLI. No telemetry event was added: the start size is a property of the build,
measured by hand. See [Orchestrator › What it starts with](../pages/orchestrator.md#what-it-starts-with).
