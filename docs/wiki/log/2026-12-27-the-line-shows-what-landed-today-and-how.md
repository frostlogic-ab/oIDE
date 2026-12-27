## [2026-12-27] build | The line shows what landed today and how long steps take

The Line's last column lists what merged today, Working, Checking and Ready to merge say how long they usually take, and
the bar says how long finished work has waited. Where each number comes from:
[screen-wall › What landed and how long steps take](../pages/screen-wall.md#what-landed-and-how-long-steps-take).

- No new IPC: `agents.listArchived` and `autopilot.runs`, read on events, never on a timer. Unknown numbers are left out.
- "Slowest step: merging" shows only when the oldest wait is longer than usual, so the bar never blames merging without data.
- An agent that reaches Ready to merge also causes a read: only the runs know when its wait began.
- When everything has landed the columns stay, instead of "No agents yet".
- No new telemetry: `wall_view_changed` already says who uses the Line.
- `?wall=line` has landed work and runs.
