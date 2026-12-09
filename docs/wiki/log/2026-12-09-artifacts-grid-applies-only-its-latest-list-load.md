## [2026-12-09] build | Artifacts grid applies only its latest list load

The e2e "Design panel on a Tailwind React design" sometimes double-clicked a grid card that still
showed the imported title ("Pricing") although the rename had landed. Cause: the grid reloads
`artifacts.list` on every `artifacts.changed`, so an import's `created` and the rename's `renamed`
start two overlapping loads, and `artifacts.list` reads the entry file of a never-edited import, so
the older load could resolve last and put the stale list back. `useLibrary` in the Artifacts screen
now applies only the latest load (list and uses). The test also waits for the renamed card before
double-clicking. Updated: [screen-artifacts](../pages/screen-artifacts.md) (Grid row).
