## [2026-12-07] build | E2E on small CI displays: capture size and window cascade

CI's E2E (windows-latest) job failed on `main` in two specs, both because the Windows runner's display is
1024x768:

- `e2e/evidence.spec.ts`: the capture came back 1024 px wide, not 1280. Windows shrinks a new window to fit
  the screen (`enableLargerThanScreen` is macOS only), so users with small screens got narrower captures
  too. The capture window is now resized to the requested content size right after it is created (a resize
  is not clamped). See [verification](../pages/verification.md#evidence-screenshots-of-the-running-app).
- `e2e/windows.spec.ts`: a 1200x760 window cannot cascade on that display, so the new window opened at the
  work area's corner, as designed. The spec now computes the expected position with `cascadePosition` from the
  real work areas and checks the size only when the display has room. See [windows](../pages/windows.md).
