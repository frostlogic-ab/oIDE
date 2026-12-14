## [2026-12-14] build | Gate checks reinstall an agent worktree's dependencies when the lockfile changed

Twice on 2026-12-14 a builder lost a check round to a false TS2307 after a merge of main added `@oide/store` to
`packages/mcp-server`: the agent's worktree had installed its dependencies once, when it was made. Now the agent's
setup records the key it installed for, and `ChecksService` runs the worktree setup again before the checks when the
key (setup command and lockfiles) changed or `node_modules` is gone, shown as the run's "Updating dependencies" step. A
setup that fails ends the run `environment: 'setup'`: the gate retries it, nothing goes to the builder. `checks_run`
gained an optional `setup` property. Pages: [verification](../pages/verification.md#dependencies-before-checks),
[telemetry](../pages/telemetry.md).
