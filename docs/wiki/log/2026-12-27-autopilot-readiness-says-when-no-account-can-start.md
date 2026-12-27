## [2026-12-27] build | Autopilot readiness says when no account can start an agent

The Accounts station of [Autopilot readiness](../pages/autopilot.md#accounts-can-a-sign-in-start-an-agent) was ready even
when the only sign-in was signed out or its CLI was not installed. Each sign-in now has a state (usable, signed out, CLI
missing, being checked, not known yet), for every CLI, in the window and in the orchestrator's `project_status`. The
station is ready with one usable sign-in and names the others; with none it is missing and offers Sign in or Install….
A sign-in no agent has used reads "Not known yet" (new station state `unknown`): not counted as ready, not a fault.
