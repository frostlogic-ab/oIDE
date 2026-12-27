## [2026-12-27] build | Answer agents that ask the same from the line

The Line has "What clears the most" along its lower edge: one card per answer, so five agents that ask for `pnpm install`
take one click. How it works: [screen-wall › What clears the most](../pages/screen-wall.md#what-clears-the-most).

- A group holds only requests of one project with the same tool and input; each is answered with its own id, as allow once.
- Departures from the design, in [ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md): no Undo on Allow and Resume, no "2 more wait behind them".
- Not in the design: "Show all" for a long command, clicks ignored for 500 ms after the cards moved, and other empty texts while something
  waits that no card can answer.
- A PowerShell request shows its whole command on tiles too; before it was the summary, cut at 120 characters.
- New telemetry: `wall_line_answered`. The card for ready branches (merge) comes on its own.
