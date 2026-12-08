## [2026-12-07] build | Base checks: a missing-dependency type error is not main failing

A base worktree without `node_modules` printed `error TS2688: Cannot find type definition file for 'deno'`
next to pnpm's "Local package.json exists, but node_modules missing" warning. The type error counted as a
code failure, so main counted as failing, Autopilot held and a "Fix main" card was filed for a commit that
builds cleanly once installed. `baseAnswer` now treats pnpm's node_modules-missing warning as decisive
("unknown", `missing_tool`), and drops TS2688 and TS2307-on-a-package errors before it looks for a code
failure: when those were the only ones, the answer is "unknown" too. A real failure next to them (another
type error, an assertion, lint errors, a missing relative module) still fails. Gate check runs
(`hasCodeFailure`) are unchanged. Page: [verification](../pages/verification.md) › Base comparison.
