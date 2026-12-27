## [2026-12-27] build | The orchestrator can change how work lands

Asked to "merge into main" or "open pull requests", the orchestrator could change the setting but was never told how, and
the refusal of the older switches sent it, and so the person, to Settings.

- Both refusals (`openPr: 'verified'`, `localMerge.<projectId>.on: true`) name the key and value that work:
  `agents.landing.mode.<projectId>` with `pull_request` or `merge_main`. The old switches stay refused, and Merge into
  main still asks in the native dialog ([orchestrator](../pages/orchestrator.md#every-command-oide_commands-and-oide_invoke)).
- Its feature file `landing-and-merge.md` documents the three values and what each needs; a test keeps the key and values
  equal to `LandingMode`.
- The sign-in refusals name sections that exist: Settings › Claude Code, Antigravity or Codex. A test checks every section
  a refused command names against the Settings screen.
- `autopilot-line.md` was over the feature files' word limit on main, which failed the same test file: shortened.
