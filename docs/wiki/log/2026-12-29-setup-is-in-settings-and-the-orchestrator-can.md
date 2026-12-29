## [2026-12-29] build | Setup is in Settings, and the orchestrator can open it

Settings › Setup (`SetupSection.tsx`, section `first-run`) is the permanent way back to first-run setup, for everybody: the six steps with done,
skipped or not done, each project's "N of 5 parts set up", and whether unfinished setup shows in the status bar. It stands first in the
section list with a count; Settings still opens on Claude Code.

- The orchestrator can open setup (`ui_open`, screen `setup`) and this section. `setup_opened` tells it apart with `from: orchestrator`.
- Searching Settings for "onboarding" now leads to Setup. It led to Appearance, for its teaching tips, when there was no setup.
- The reminder saves `tabShown`; the status bar tab it speaks of is the next card.

Pages: [setup](../pages/setup.md), [screen-settings](../pages/screen-settings.md), [orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
