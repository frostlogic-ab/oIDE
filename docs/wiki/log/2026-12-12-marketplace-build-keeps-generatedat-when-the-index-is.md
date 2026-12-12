## [2026-12-12] build | Marketplace build keeps generatedAt when the index is unchanged

`tools/marketplace-index/build.mjs` stamped a fresh `generatedAt` into `bundled/index.json` on every
run. oIDE's Build check runs `pnpm build` on each agent branch and commits the result, so every
submit changed that one line and conflicted with main on the next merge. The build now reads the
index on disk and keeps its `generatedAt` when everything else is equal (`keepGeneratedAt` in
`lib.mjs`), so an unchanged tree rebuilds to a byte-identical file. See [marketplace](../pages/marketplace.md).
