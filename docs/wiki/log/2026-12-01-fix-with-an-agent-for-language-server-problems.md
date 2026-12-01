## [2026-12-01] build | Fix with an agent for language-server problems

Files can hand a language-server problem to a new agent. The Problems list in File activity has
"Fix with an agent" (one problem) or "Fix all with an agent" in its header and a per-row button; the
editor offers the same as a quick fix (the problem hover's Quick Fix, the light bulb, Ctrl/Cmd+.).
Each opens Spawn with the file as context and a goal that quotes the problems and asks for a fix of
the cause, not a silenced check; the user edits or starts it there. New telemetry event
`files_problem_fix`. Pages: [screen-files](../pages/screen-files.md),
[telemetry](../pages/telemetry.md).
