## [2026-12-27] build | Work that waits for you has its own mark on the Line

On the Line, work whose gate failed looked like an agent fixing its checks, and work whose checks never ran looked like
work being checked, so people waited for something that would never finish.

- Two new marks, a filled amber circle with "!": `failed` (Working) and `unchecked` (Checking, also while the checks list
  waits to be accepted), each with its own chip ("failed, needs you", "not checked, needs you")
  ([screen-wall](../pages/screen-wall.md#the-line)).
- They sort before work oIDE is still on, in Checking too.
- The row's name and tooltip give the gate's reason, and the tooltip says that Review is the next step.
- In Checking the chips wrap below the number when a not checked chip is there; in narrow windows it stays, as mark and number.
- Telemetry: `wall_line_chip_pinned` takes `failed` and `unchecked` ([telemetry](../pages/telemetry.md)).
