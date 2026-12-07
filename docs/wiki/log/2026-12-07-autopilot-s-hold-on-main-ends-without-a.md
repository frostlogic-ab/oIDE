## [2026-12-07] build | Autopilot's hold on main ends without a restart

"Autopilot holding: main fails Build" still needed an oIDE restart after a person fixed main (1.2.0).
Which fixes stayed stuck, read from `BaseChecksService` and replayed in tests:

1. **A local commit on main**: ended the hold (a checkout change pokes a look, the tip moved). Not stuck;
   now covered end to end with Autopilot (the next approved card starts from `onMainChanged` → `poke`).
2. **A PR merged on GitHub**: stuck until someone pulled. The record follows the agent's base ref, which
   is the local `main` whenever it exists, and a fetch moves only `origin/main`.
3. **Background fetch off**: stuck for good when the record is on `origin/main` (nothing fetched it).
4. **A fix outside git** (a tool installed, `.oide/setup` fixed): waited out the 30-minute answer.
5. The hold's start and end were logged at debug only: `main.log` said nothing.

Fixes ([verification › What main fails](../pages/verification.md#not-caused-by-this-branch-the-base-comparison),
[autopilot](../pages/autopilot.md)):

- The tip is the newer of `main` and `origin/main` when one contains the other (`tipOf`).
- While a project holds, it fetches only its default branch (`GitService.fetchBranch`) and looks again
  every 90 seconds, whatever the fetch interval says.
- **Check main again** on the status-bar hold and the board's Autopilot line (`autopilot.checkMain`):
  fetch, drop the kept answer for the tip, run the checks now; "Checking main…" while it runs, and a toast
  saying what the checks said.
- The same tip giving no answer twice: the tooltip says "oIDE could not run Build on main: <why>".
- Info lines in `main.log` when a hold starts and ends (project, ref, commit, check names, why it ended);
  telemetry `autopilot_main_hold` ([telemetry](../pages/telemetry.md)).
