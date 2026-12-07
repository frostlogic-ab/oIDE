## [2026-12-07] build | Status bar redesign: one Agent CLIs chip, work in flight that gives way, a right side that never clips

At normal widths the 26px status bar ran out of room and cut its right edge: three "… CLI connected" chips, a
`shrink-0` Autopilot line and a `shrink-0` Landing line pushed the plan meter half off screen and hid Tokens today,
the bell and "projects open". The bar now has priorities ([desktop-shell](../pages/desktop-shell.md)):

- One **Agent CLIs** chip (a dot per installed CLI, "3 CLIs") with a popover: each CLI's version, state, plan,
  Sign in and Settings, plus the counts, projects open and Tokens today. A CLI that needs the person keeps its own
  warn chip with the action it had ([antigravity](../pages/antigravity.md), [codex](../pages/codex.md)).
- Autopilot and Landing shrink and truncate, full line in a hover/focus tooltip, Pause whole
  ([autopilot](../pages/autopilot.md)); the sessions count lives in the flexible spacer, so it goes first.
- The footer is a container: Tokens today and "projects open" hide under 1100px of bar, Landing drops the card
  title under 1600px, and `justify-end` makes any overflow clip at the left, never the meters or the bell.

A detail worth keeping: a `flex-shrink` weight (`shrink-[1000]` on the counts) is not enough to make one item go
first, because shrink is proportional; the others still lose a fraction of a pixel and show an ellipsis. Putting the
counts inside the `flex-1` spacer fixes it. E2E: `e2e/status-bar.spec.ts`. dev:web: `?clis=all` / `?clis=problems`.

Review round 1: the e2e now reaches the full bar for real (plan meter, Rate limited, Autopilot holding on "main
fails", Landing "checking") rather than only switching Autopilot and Landing on. Two things learned on the way: the
base comparison reads a check's failure as the code's only when its output looks like one (an `AssertionError`), else
"unknown" on a project without setup; and a rate-limited Claude Code agent stops the gate's send-backs (and so its
base comparison) for the whole account. A teaching tip open when its anchor hides now closes.
