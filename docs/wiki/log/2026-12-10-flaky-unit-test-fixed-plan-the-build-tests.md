## [2026-12-10] build | Flaky unit test fixed: Plan the build tests wait for Start

`Artifacts.test.tsx` "a design on no card plans it all" sometimes timed out waiting for `artifacts.planBoard`.
The wait was not too short; the click was lost. The Plan with an agent dialog keeps Start planning off until the
design's versions and last plan are read (`useSinceDesigns`), and the test clicked as soon as the dialog showed.
Delaying the mock's `artifacts.designPlanned` by 150 ms failed it every time, along with three other
Plan the build tests.

Their shared helper (`openPlanBuild`) now waits until Start is on, and the fourth test uses the helper too. With
the same delay all 67 tests pass. The rule is in [testing](../pages/testing.md#load-and-flakes). The app is unchanged.
Found on the way and filed as its own card: Start right after picking another board plans on the previous one.
