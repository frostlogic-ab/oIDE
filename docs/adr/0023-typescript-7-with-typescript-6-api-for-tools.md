# ADR 0023: TypeScript 7 type-checks the repo; tools that load TypeScript get their own copy

- Status: accepted
- Date: 2026-11-28
- Amends: [ADR 0020](0020-bundle-common-language-servers.md) (how the bundled TypeScript is staged)

## Context
The root devDependency `typescript` moves from ~5.9 to TypeScript 7 (~7.0.2), the native Go port of
the compiler: 8-12x faster full builds and lower memory. Its npm package ships only a `tsc`
binary (plus platform packages). `require('typescript')` gives only `version`, and there is no
JavaScript compiler API and no `tsserver.js`. A new API is planned for 7.1. Two things in this repo
still load the JavaScript TypeScript:

- **typescript-eslint** (`pnpm lint`) imports the compiler API through a `typescript` peer
  dependency. 8.x refuses to load on TS 7 ("typescript-eslint does not support TS 7.0"), and its
  maintainers point to the "Running side-by-side with TypeScript 6.0" setup in the TS 7.0 notes.
- **typescript-language-server**, shipped by `@oide/language-servers` (ADR 0020), runs the
  `lib/tsserver.js` next to whatever `typescript` it resolves from its own folder.

`node-linker=hoisted` puts the root's TypeScript 7 at `node_modules/typescript`, so both would
resolve it. The TS 7.0 notes suggest renaming instead (`"typescript": "npm:@typescript/typescript6"`,
TS 7 as `"@typescript/native"`). That keeps the `typescript` name on 6.0, and the bundled server
would still find no `tsserver.js` (the compatibility package has none).

## Decision
- The root `typescript` is `~7.0.2`. Every package's `typecheck` and the extension-api build run
  TypeScript 7's `tsc`. `@oide/language-servers` keeps its `typescript` ~5.9 dependency as the one
  place the bundled server's version is declared (the hook, `stage.mjs` and the licence notices read
  it). pnpm installs that copy under the package too, so its typecheck calls the root `tsc` by path
  rather than the nested `.bin`.
- `.pnpmfile.cjs` (a pnpm `readPackage` hook, applied before resolution and recorded in the lockfile
  as `pnpmfileChecksum`):
  - typescript-eslint's packages and `ts-api-utils` get `typescript` as a regular dependency on
    `npm:@typescript/typescript6@^6.0.2` (Microsoft's TS 6 compatibility package) instead of a
    peer. pnpm nests that copy under each of them.
  - `typescript-language-server` gets a `typescript` dependency with the range
    `@oide/language-servers` declares, so in development it resolves TypeScript 5.9.
- `stage.mjs` stages the TypeScript the server resolves from its own folder (nested under it). It
  stops if that copy has no `lib/tsserver.js` or is not the version `@oide/language-servers` installs.
  `tools/licenses/notices.mjs` records that same copy. The pruning walk no longer descends into
  nested `node_modules` (they are staged and pruned as packages of their own); otherwise the
  nested TypeScript lost its `lib.*.d.ts`. Only the server's TypeScript keeps them.
  `smoke.mjs` now also requires that the type error be the only diagnostic on a document that
  needs the standard library.

## Consequences
- `pnpm typecheck` runs on TypeScript 7. Code that passed 5.9 passes 7.0 unchanged, and the
  extension-api build emits the same JavaScript and declarations byte for byte.
- Lint keeps its rules on the TS 6 API. When typescript-eslint supports TypeScript 7
  (typescript-eslint issue 10940, targeting 7.1), delete that half of the hook.
- Editors cannot use the workspace's TypeScript 7 as a tsserver. VS Code falls back to its
  bundled TypeScript, or the "TypeScript Native Preview" extension provides TS 7's own LSP server.
- Bumping the bundled server's TypeScript is one edit in `packages/language-servers/package.json`
  and a `pnpm install`, which re-resolves the server's copy too (the hook reads the same range).
  `stage.mjs` fails if the two copies ever differ.
