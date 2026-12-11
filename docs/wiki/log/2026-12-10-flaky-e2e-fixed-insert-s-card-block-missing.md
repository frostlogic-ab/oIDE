## [2026-12-10] build | Flaky E2E fixed: Insert's Card block missing from Assets (stale artifact load)

`artifacts.spec.ts` "Insert" once failed on its first attempt (the first run after a build) because the Card
block of `about.html` never showed in Assets. The test creates the design (v1, `index.html` only) and at once
writes `about.html` (v2). Each write sends `artifacts.changed`, and the Artifacts screen's `useDetail`
(`index.tsx`) started an `artifacts.get` for each without keeping order: a load started before the second
write (it reads v1) could resolve after the v2 load and replace it. The Viewer then stayed on v1, and the
Assets list (`useDesignAssetList` in `Comments.tsx`, read for the Viewer's saved version) had no `about.html`,
so no Card. A slow cold start makes the late reply more likely, which fits the one failure seen.

Now only the latest load started is applied, the way `useLibrary` already does for the list. A unit test in
`Artifacts.test.tsx` resolves the two replies out of order and fails without the fix. The e2e flake did not
reproduce here in 8 runs before the fix (the race is narrow), so the unit test is the proof of the cause; after
it, "Layers" then "Insert" passed in 6 of 6 runs with retries off, the first right after a build. The [Artifacts screen](../pages/screen-artifacts.md) page notes
the rule under "Agent writes while open".
