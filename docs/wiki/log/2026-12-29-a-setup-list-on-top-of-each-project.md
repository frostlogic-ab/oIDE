## [2026-12-29] build | A setup list on top of each project's settings

Settings › Projects shows "Set up <project>" on top of each open panel: trust, dependencies, checks, how work lands and a board, each
read from the real settings with the button that does it ([setup](../pages/setup.md#a-projects-setup-list),
[screen-settings](../pages/screen-settings.md#project-setup-list)). `projectParts` holds the rules for the other setup screens and the
readiness panel. Dependencies differ from the design: a trusted project with no lockfile and no setup command is not done.

- Add all N… sends one `checks.save`, so there is one native question. Checks a project already declares are accepted with
  `checks.accept` instead: its hash guards against a file that changed, and nothing is written.
- The checks editor now keeps unsaved edits beside checks that land on disk meanwhile; before, saving those edits dropped them.
- The anchor is `project-setup`, also for `ui_open`. Hide is per project, in localStorage; the anchor undoes it.
