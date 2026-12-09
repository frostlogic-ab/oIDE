## [2026-12-09] review | Styles e2e Save flake was a stale selector, fixed on main

Card c_8r53xx35vd reported that `e2e/artifacts.spec.ts` "Styles: changing --accent recolours every page of a
multi-page design after Save" timed out on `getByRole('region', { name: 'Styles' }).getByRole('button', { name: 'Save' })`
right after the live recolour passed. It was not a flake: the variable changes' Discard / Save strip had moved to the
foot of the Design panel (labelled "Save variable changes"), and the branch that hit it still had the old selector.
Commit 2a6c11e2f ("follow the Design panel's variable Save") updated the test and reached main through the
"Fix main: CI fails on 0773305" merge. On main, two full runs of
`playwright test e2e/artifacts.spec.ts --retries=0 --workers=1` on Windows passed 19/19, the Styles test included.
No code change was needed. See [testing](../pages/testing.md) and [artifacts](../pages/artifacts.md).
