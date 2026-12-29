## [2026-12-29] build | Autopilot's line says Has a question

A live marker on the Autopilot screen said "Needs permission" for an agent with an open `AskUserQuestion`, while the Wall,
Focus and the board said "Has a question". `liveStatus` (`Autopilot/runs.ts`) now asks `asksQuestion` first; the amber and the
stage are unchanged, and a real permission reads as before. Updated: [screen-autopilot](../pages/screen-autopilot.md#live-agents).
