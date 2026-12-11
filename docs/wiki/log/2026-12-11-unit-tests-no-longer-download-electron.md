## [2026-12-11] build | Unit tests no longer download Electron

`confirmNative` (apps/desktop/src/main/security/confirm.ts) imported `electron` even in plain Node. Outside
Electron that is the npm package, whose `index.js` downloads the Electron binary when
`node_modules/electron/dist` is missing. In a fresh worktree, two test files (core-fixes SEC-07 and
landing-mode "Merge into main") raced to extract it and printed os error 183 into the Test check's output.
It now answers Cancel before the import when `process.versions.electron` is unset, as the import already
did in effect; a regression test checks that the package is never loaded. Rule added to
[testing](../pages/testing.md#main-process-integration-testintegration).
