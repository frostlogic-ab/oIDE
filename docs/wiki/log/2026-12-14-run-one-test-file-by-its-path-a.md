## [2026-12-14] build | Run one test file by its path: a bare name matches the worktree folder

Card c_1l4lwpdlty: a flake card asked to validate with `npx playwright test files-search`, and in the worktree
`…\e2e-files-search-ctrl-k-finds-a-file-by\…` that ran all 88 e2e tests (14.3 min) instead of the spec's 4,
because Playwright reads a bare filter as a regex on each spec's full path and oIDE names worktree folders after
the card. The agents' launch prompt (`gateChecksContract`: "a single test file … pass its path") and the board
planner's acceptance-criteria rule (`boardPlanBrief`) now say to name a test file by its path, never a bare name;
CLAUDE.md says the same for oIDE's own e2e. Worktree folder names are unchanged: a path works in any folder.
See [testing](../pages/testing.md), [verification](../pages/verification.md), [kanban boards](../pages/kanban-boards.md).
