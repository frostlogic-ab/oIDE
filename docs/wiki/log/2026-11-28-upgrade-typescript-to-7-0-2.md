## [2026-11-28] build | Upgrade TypeScript to 7.0.2

The root devDependency `typescript` moves from ~5.9 to ~7.0.2, the native compiler. Every package's
typecheck passes on it unchanged, and the extension-api build emits identical JavaScript and
declarations. TypeScript 7 ships no compiler API and no tsserver, so `.pnpmfile.cjs` gives
typescript-eslint TypeScript 6 (`@typescript/typescript6`) and the bundled `typescript-language-server`
its own TypeScript 5.9. `stage.mjs` now stages the server's nested copy with its `lib.*.d.ts` (and checks its version), and
`smoke.mjs` checks for them. Decision: [ADR 0023](../../adr/0023-typescript-7-with-typescript-6-api-for-tools.md).
Pages: [testing](../pages/testing.md) (typecheck and lint), [packaging](../pages/packaging.md)
(language servers).
