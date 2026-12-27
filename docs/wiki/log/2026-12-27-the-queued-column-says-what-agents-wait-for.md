## [2026-12-27] build | The Queued column says what agents wait for and links to the limit

The Line said only "Waits for a free slot", and a queued tile named Settings › Agents as text, so a new user could not tell how many agents
may run or where to change it. See [screen-wall › The line](../pages/screen-wall.md#the-line).

- With queued agents the column says "4 of 4 agents running. The next one starts when one finishes." and links to the limit. After the limit was
  lowered below what runs it says how many must finish; with room left, that the next one starts soon.
- `holdsRunningSlot` (`packages/protocol/src/agent.ts`) counts as the limit does, over every project and account. The supervisor takes its
  statuses from the same set (`RUNNING_SLOT_STATUSES`).
- New Settings anchor `max-running`, for the two links, `ui_open`, drive mode and the orchestrator's link to a refused change of the limit.
- New event `wall_limit_opened` (`from`: line or tiles) in [telemetry](../pages/telemetry.md#workspace-eventsworkspacets).
