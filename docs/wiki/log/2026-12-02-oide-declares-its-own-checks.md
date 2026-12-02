## [2026-12-02] build | oIDE declares its own checks

The oIDE repository now declares its own measured checks in `.oide/checks.json`: Typecheck,
Lint, Test and Wiki lint, with timeouts of 600, 600, 1200 and 120 s. Agents working on oIDE in
oIDE go through the gate instead of reporting their own `pnpm test`. `.oide/config.json` adds the
setup line `pnpm install --frozen-lockfile --prefer-offline`, because a fresh worktree has no
`node_modules` and every check would fail without it. `test/oide-own-checks.test.ts` keeps both
files valid.

Measured on this machine with two suites running at once and four other agents at work: Test took
230 to 270 s, Lint up to about 120 s, a cold Typecheck 44 s, Wiki lint 5 s. Under that load 26 to 30
integration tests time out. The same files pass alone, so this is the "Flaky tests under load"
card's work, which still blocks turning the gate on for this repo.

Pages: [verification](../pages/verification.md#oides-own-checks-this-repository), CONTRIBUTING.md.
