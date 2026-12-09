## [2026-12-09] build | Point and comment e2e waits for pick mode and a pointer that reaches the frame

`apps/desktop/e2e/artifacts.spec.ts` › "point and comment" failed its first attempt on every ubuntu and
windows CI run and passed on the retry (macOS always passed). The CI trace and screenshot show Comment
pressed and its hint shown, but no hover outline on the heading the click landed on, so the frame's
page never picked anything. It did not fail locally: on Windows, alone or after the earlier
artifacts tests, after every spec file CI runs before it, with the renderer's CPU throttled 6x, or
with the GPU off.

The test now waits for the two steps apart: the frame's page is in pick mode (the picker sets a
crosshair cursor), then hovering the heading draws the picker's outline (hover tried again until it
does), and only then it clicks and expects the "What should change here?" box. A pointer that misses
the page once is retried. A frame that never turns pick mode on still fails, at the crosshair check
and not at the box. The picker and [the Artifacts screen](../pages/screen-artifacts.md) are
unchanged.
