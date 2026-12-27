## [2026-12-27] build | Deny on the permission cards of the Line

A permission card in the Line's answer strip had only Allow, so refusing took the D key on a selected row or opening the agent.
It now has Deny beside it ("Deny for both", "Deny for all 3"):
[screen-wall › What clears the most](../pages/screen-wall.md#what-clears-the-most).

- `denyAll` and `allowAll` share one function: only the request ids that were on the card, each checked again before it is answered.
- Plans, questions and requests to start an agent still have only Answer, which opens Focus.
- The accessible names of both buttons say what they answer ("Deny: pnpm install").
- `wall_line_answered` has `answer` (allow, deny) for permission cards ([telemetry](../pages/telemetry.md)).
