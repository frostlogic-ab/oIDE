## [2026-12-12] build | Base checks rerun only the failing test files

The base comparison (`base-checks.ts`) ran each failed gate check once on the merge-base and read that
single exit: one flaky or load-timed-out test on main made the base answer "unknown" (or "failing"), so the
gate could not tell the branch's failure from main's and Autopilot could hold on noise. A check with
`rerunFiles` whose first try on the base fails now runs the failing files its fresh report names once
more, one at a time (`runCheckFiles`), as gate and landing checks already did; the answer and a fixer
card's excerpt come from that rerun. It follows Settings › Agents › Rerun a failed check once. See
[verification](../pages/verification.md) (Base comparison).
