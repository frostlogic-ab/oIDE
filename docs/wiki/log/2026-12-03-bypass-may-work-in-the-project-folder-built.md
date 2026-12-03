## [2026-12-03] decision | Bypass may work in the project folder; built-in techniques off by default

[ADR 0043](../../adr/0043-bypass-may-work-in-the-project-folder.md): with Settings › Claude Code › Allow
Bypass permissions on, a Claude Code agent may run in Bypass in the project folder, at spawn and on a mode
change. Spawn no longer greys out "Project folder directly (not with Bypass)" and its warning says the agent
edits your checkout directly; Focus and the artifact Agent panel offer Bypass to project-folder agents; main,
the supervisor and `buildLaunch` stop refusing it, and `--allow-dangerously-skip-permissions` now goes to every
Claude Code agent when Allow Bypass is on. Agents started by agents, Autopilot, schedules, reviewers and board
planners still never run in Bypass. The CLAUDE.md security rule changes with it.

The three built-in techniques (Adversarial review, Full docs and tests, Quality gates must pass) now ship off
(`enabledByDefault: false` in `BUILTIN_TECHNIQUES`). Settings saved before keep their own choice.

Pages: [security](../pages/security.md), [screen-spawn](../pages/screen-spawn.md),
[screen-focus](../pages/screen-focus.md), [screen-artifacts](../pages/screen-artifacts.md),
[screen-settings](../pages/screen-settings.md), [cli-integration](../pages/cli-integration.md),
[review-conformance](../pages/review-conformance.md).
