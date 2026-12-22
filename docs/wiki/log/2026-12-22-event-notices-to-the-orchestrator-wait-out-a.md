## [2026-12-22] build | Event notices to the orchestrator wait out a pause of notifications

While notifications are paused (Do not disturb), an agent that finished, failed or needed the person still woke the
orchestrator for a turn nobody heard. `OrchestratorHeardService` now holds those events, Needs you included, and sends
the newest 20 as one notice when the pause ends: on Resume, or by a timer when its time passes. Permission prompts and
questions answered meanwhile are left out. Held events live in memory, so a restart during a pause drops them. Toasts,
the app icon badge and drive mode's own notices are unchanged; `orchestrator_notice` counts the one notice on resume
([orchestrator](../pages/orchestrator.md#what-the-orchestrator-hears-mainservicesorchestrator-heardts)).
