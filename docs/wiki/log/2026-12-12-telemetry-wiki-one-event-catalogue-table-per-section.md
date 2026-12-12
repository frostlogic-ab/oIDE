## [2026-12-12] build | Telemetry wiki: one Event catalogue table per section

The Event catalogue in [telemetry](../pages/telemetry.md) was one 159-row table, and every new event
added a row near its end, so parallel changes kept conflicting there. It is now one `###` subsection
per section file in `packages/protocol/src/telemetry/events/` (App, Agents, Source control, Files,
Artifacts, Design, Boards, Autopilot, Workspace), in `TELEMETRY_EVENT_SECTIONS` order, each heading
naming its file. Every row moved unchanged; the session data note moved above the tables, and
"Which version each user runs" stays after them. Adding an event step 3 now says to add the row to the
table of the event's section.

`test/telemetry-docs.test.ts` keeps the "every event is listed" check and adds two: one subsection
per section in catalogue order, and each event listed exactly once, under the subsection of the
section file it is declared in. A misplaced row fails with the event's name and the subsection it
belongs in.
