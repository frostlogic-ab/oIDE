## [2026-12-27] build | Turning on Merge into main also asks to accept the checks

People said yes to "Merge Verified work into main?", were told that it was done, and nothing landed: the project's
checks also had to be accepted, and nobody said so.

- When the checks are not accepted, "Run these checks on agents' work?" follows at once, once the mode is saved, from
  Settings and through the orchestrator. It lists every command and stays a separate yes (`askToAcceptChecks`, shared with
  `checks.accept`). The first dialog says that it comes next.
- Declined, or the list changed while it was open: the mode stays, nothing is accepted, and `settings.update` answers `say`
  beside the settings, so the orchestrator tells the person that nothing lands yet
  ([orchestrator](../pages/orchestrator.md), [verification](../pages/verification.md#how-work-lands-one-choice-per-project)).
- In drive mode `checks.accept` and `checks.save` open the project's Checks block first.
- New event `checks.listChanged`: screens that show the list as not accepted read it again once it is accepted elsewhere.
- Telemetry: `landing_checks_asked` ([telemetry](../pages/telemetry.md)).
