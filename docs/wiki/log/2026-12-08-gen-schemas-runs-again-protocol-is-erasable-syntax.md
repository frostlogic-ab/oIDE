## [2026-12-08] build | gen:schemas runs again: protocol is erasable-syntax only

`pnpm --filter @oide/store gen:schemas` failed under Node's strip-only TypeScript
(`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`) because `BoardPlanError` in `packages/protocol/src/board-plan.ts`
used a constructor parameter property. The field is now declared and assigned in the constructor, and
`packages/protocol/tsconfig.json` sets `erasableSyntaxOnly`, so `pnpm typecheck` catches the next one.
The regenerated schemas matched the committed ones. See [storage](../pages/storage.md).
