## [2026-12-27] build | Review's main button matches how the project lands work

The large button in Review was always Open pull request, also in a Merge into main project and also disabled without the
GitHub CLI, while the merge that worked was a faint text button. Now it is the way the work lands
([The main button](../pages/screen-review.md#the-main-button)).

- Merge into main projects, and any project where no pull request can be opened, get an enabled **Merge into main**; the
  other action is the secondary button. "Merge worktree into main locally" is now "Merge into main" everywhere.
- `git.prAvailable`'s reasons say the fix too (install `gh` and sign in, or add a remote).
- Work with an open pull request keeps View and Push first, also without `gh` (it was a disabled Open pull request).
- The landing note adds "No click needed: … does it now." while oIDE lands the work itself (`useLandsWithoutClick`).
