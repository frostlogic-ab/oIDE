## [2026-12-22] build | The orchestrator reads a setting before it says what it is

The orchestrator said Autopilot was off when it was on: it had switched it off earlier in the conversation, it was
switched on again later, and it answered a notice from memory. Now:

- The contract requires a read in the same turn before it says what a setting or switch is (`autopilot.status` with the
  `boardId`, `settings.get`, `project_status`), also when it replies to a notice, and the status rule names those reads.
  A read that fails is said as "could not be checked".
- `project_status` reports `null` for a board's `autopilot.on`, `paused` and `boardsOn` when `autopilot.status` could not
  be read; it used to say off and not paused.
- The feature map says the same for `autopilot.status` and `settings.get`.
- Manual eval case 16: 3 runs of 3 read `autopilot.status` first; with the contract from before, none did.

No telemetry: the change is in instructions and in a read-only answer.

Pages: [orchestrator](../pages/orchestrator.md#manual-eval).
