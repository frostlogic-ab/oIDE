## [2026-12-27] build | The Line's answer strip says who else waits for you

The strip showed at most five cards and dropped the rest without a word, and with no card it only said that N agents wait "in another
way". See [screen-wall › What clears the most](../pages/screen-wall.md#what-clears-the-most).

- With more than five cards it ends with "and N more", which shows them all ("Show fewer" goes back). The button is beside the row of cards, so it
  is on screen also when that row scrolls sideways.
- With no card it says what the agents wait for ("2 failed their checks, 1 was not checked"), in the order of their rows, and "Show them"
  selects the first of those rows and scrolls to it.
- `askGroups` returns every group now; the strip does the cut.
- New telemetry: `wall_line_rest_shown` ([telemetry](../pages/telemetry.md)).
