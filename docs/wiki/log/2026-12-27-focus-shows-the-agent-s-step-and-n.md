## [2026-12-27] build | Focus shows the agent's step, and N goes on to the same kind of need

The Focus header says how far the work has come (Queued, Working, Checking, Ready to merge, Landed), shows the status next
to the title and has "Next that needs you · N":
[screen-focus › Step, status and the next that needs you](../pages/screen-focus.md#step-status-and-the-next-that-needs-you).

- N in Focus takes the same kind of need first, also right after the open agent was answered. Outside Focus it is unchanged.
- "running 19m" counted from the agent's creation, so it became "created 19m ago"; a status has a time only when one is recorded.
- The mode menu was cut off at 1100px when many actions showed; the menus are now outside the text that gets cut.
- New telemetry: `focus_next_needs_you { via, same_kind }`.
