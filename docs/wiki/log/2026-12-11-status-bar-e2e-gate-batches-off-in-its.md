## [2026-12-11] build | Status bar e2e: gate batches off in its project

CI on `main` went red with gate batches (ADR 0050): `e2e/status-bar.spec.ts` needs one agent's branch to fail a check
that main fails too. With batches on (`auto`), that agent was checked together with the one that adds the missing file,
so the stacked tree passed (slowly, by the fixture's design) and main was never recorded as failing. The spec now sets
`agents.verification.gateBatch` to 1 for its project; what it asserts about the bar is unchanged. Page:
[desktop-shell](../pages/desktop-shell.md).
