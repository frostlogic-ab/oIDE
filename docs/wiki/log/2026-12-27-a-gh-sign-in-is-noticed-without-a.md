## [2026-12-27] build | A gh sign-in is noticed without a restart

`GhCli.available()` cached "not signed in" for the whole run and nothing called `refresh()`, so the repository
picker and pull requests stayed off after a correct `gh auth login` until oIDE restarted. A yes is still cached for
the run; a no now expires after 15 s (`GH_UNAVAILABLE_TTL_MS`), which covers every caller, and opening the Clone tab
asks gh again at once (after a no only: `gh auth status` also fails offline). The window kept its own no for the
session too, for Open PR on tiles, in Focus and in the agent menu: `stores/prAvailability.ts` now asks again on mount,
`git.changed`, window focus and a Clone tab that found gh signed in. Pages: [git-worktrees](../pages/git-worktrees.md),
[new-project](../pages/new-project.md), [screen-wall](../pages/screen-wall.md).
