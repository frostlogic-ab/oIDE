## [2026-12-08] build | gen:schemas runs on Node 24 again

`pnpm --filter @oide/store gen:schemas` failed with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`: `BoardPlanError`
in `packages/protocol/src/board-plan.ts` used a constructor parameter property, which Node's strip-only
TypeScript mode refuses. The field is now declared and assigned in the constructor body, and
`packages/protocol` is typechecked with `erasableSyntaxOnly` so the shared contract cannot regress.
See [protocol](../pages/protocol.md).
