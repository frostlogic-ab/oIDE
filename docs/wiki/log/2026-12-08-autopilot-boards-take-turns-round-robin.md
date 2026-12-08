## [2026-12-08] build | Autopilot boards take turns (round robin)

With Autopilot on for several boards, the one start of an evaluation went to the board with the fewest
starts today: a board switched on at noon took every start until it caught up, a tie always went to the
first board switched on, and a board whose agents held every slot competed as if it had none. Now the
boards take turns: a fixer of a failing main first, then the board with the fewest live Autopilot
agents, then the board served longest ago (`lastServed` in the local state, set on every start, fixers
too; never served goes first). A board that holds keeps its place. Nothing else in the governor changes.
No ADR: the brief does not fix the order between boards. See
[autopilot › The governor](../pages/autopilot.md#the-governor-hard-rule-6).
