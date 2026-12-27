## [2026-12-27] build | The orchestrator's countdown says exactly what will happen

The countdown pill said "Change settings", "Merge work" or "Delete an artifact" without saying which. It now names the
setting and its new value ("Change Max running to 5", "Change 3 settings: …") and the agent, artifact or project ("Merge
Fix login into main", "Delete Landing page"), looked up in main when the countdown starts. Titles are cleaned and cut at
80 characters; an unknown id keeps the general line; a text that may hold a secret is never shown, only its setting's
name. The pill wraps instead of cutting the line. No telemetry change: `orchestrator_confirmation` already counts the
outcome, and labels are never sent. See [the orchestrator](../pages/orchestrator.md).
