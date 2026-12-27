## [2026-12-27] build | Run their checks again on the line alarm banner

The banner for several agents that failed the same tests told the person to run their checks again, with no button
for it. It now has one, and says "The same tests fail in N agents".

- `verification.rerunLine { lineId }` starts the gate again for every agent held for that alarm that may start; the
  others come back with a reason (plan limit, not idle, conflicts, PR fix, budget, gate off) and the banner names them.
- `verification.line` stays on the `checking` state of such a rerun, so the banner stays, busy, until the checks end.
- Work that still fails the same way is held again, also after the hour or a restart (`LineAlarms.renew`).
- New gate trigger `line_rerun` (`verification_gate` telemetry; not in the flow numbers; one card line when Verified).

Pages: [verification](../pages/verification.md), [screen-wall](../pages/screen-wall.md), [telemetry](../pages/telemetry.md).
