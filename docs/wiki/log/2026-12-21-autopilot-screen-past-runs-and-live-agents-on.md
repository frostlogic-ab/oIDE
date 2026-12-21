## [2026-12-21] build | Autopilot screen: past runs and live agents on the line

The Autopilot screen now loads `autopilot.runs` for a range (7 days, 30 days, Year; route param `range`) and a starter
(Autopilot | Anyone) and puts it on the line: runs and median time on each stage with an accent fill by share of time,
a count on each edge (Checks' and Review's send-backs on separate lanes, pre-split rounds on a "Sent back (step not
recorded)" lane), the outcomes above the graph, and a Past runs block in the inspector. Live agents show as markers on
their stage (`lineNodeOf`), opening Focus on a click. Empty states for no project and no runs. Pages:
[screen-autopilot](../pages/screen-autopilot.md).
