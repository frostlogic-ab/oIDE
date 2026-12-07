## [2026-12-07] build | Status bar Autopilot names its board or project, popover lists every board

With Autopilot on for several boards, the status bar said "Autopilot holding: main fails Build · 1 running · 15
waiting": no project, counts summed over every board, "waiting" meaning the opposite of the board's "waiting", and
Check main again reaching only the first held board. The line now names the board, the number of boards, the held
project ("Autopilot · oide: main fails Build (2 boards) · fixing") or "2 projects holding", and says "queued" for
startable cards. Clicking it opens a popover with every board by project: one hold row per held project (Check main
again and Open fixer for that project only), each board's line and counts (opens the board), and Pause / Resume all
boards. `AutopilotBoardStatus` gains `title`, `projectId`, `nextTitle` and `queueName`.
Pages: [autopilot](../pages/autopilot.md#ui); ADR 0039 amendment 2026-12-07.
