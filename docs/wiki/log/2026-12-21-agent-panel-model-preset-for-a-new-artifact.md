## [2026-12-21] build | Agent panel: model preset for a new artifact conversation

The Agent panel's start composer (Claude Code only) gets a **Model preset** select with a one-line
`strategySummary`, preselected on the project's preset; the Model select changes only the preset's lead.
`artifacts.startAgent` takes an optional `strategy` (wins over `model`); main runs it on Claude Code and refuses a
non-`single` one on Codex and Antigravity (`invalid_input`). Pages: [artifacts](../pages/artifacts.md#model-preset),
[screen-artifacts](../pages/screen-artifacts.md). Tests cover the picker and the transcript's subagent cards (Open → Focus).
