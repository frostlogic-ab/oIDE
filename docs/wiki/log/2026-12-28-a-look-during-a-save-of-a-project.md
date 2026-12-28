## [2026-12-28] build | A look during a save of a project's checks no longer asks to accept them

`ChecksService.save` writes `.oide/checks.json` and then accepts it. While runs wait, the look every 5 s could read
the list in between and ask the person to accept the list they were saving; the runs showed "accept" for a moment.
Now `forProject` waits for a save under way and reads again when one began during its read, so a save is one step for
every reader (looks, a run's start, the gate). Saves of one project follow each other. A failed save accepts nothing,
and a list something else writes during a save still asks. No telemetry change: `checks_list_changed` still counts
the save once. Page: [verification](../pages/verification.md#a-changed-list-reaches-waiting-work).
