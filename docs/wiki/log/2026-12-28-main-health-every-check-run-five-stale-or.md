## [2026-12-28] build | Main health: every check run, five stale or racy tests and one race fixed

All checks were run on `main` after a large Autopilot batch (df523bd2c).

- **A bug in the app**: removing a speech model could leave it "installed" for the rest of the run: a status check under way
  (a progress event's) remembered the files just before they went. `SttModelStore.remove` now forgets the model after the
  files are deleted ([voice-in](../pages/voice-in.md)).
- **Tests behind intended changes**: failed-gate work is amber (`StepTracker.test.tsx`), Autopilot's "no card" reason has a second
  sentence (`phone-autopilot.spec.ts`), and a phone's projects are in the Projects sheet (`phone-controls.spec.ts`).
- **Tests that depended on the machine**: the web server read no `OIDE_E2E_CPU_LOAD`, so `phone-review.spec.ts` waited for a busy
  machine; `phone-sheets.spec.ts` scrolled before the app had the new window height; and without a display Chromium reports
  no mouse, so no `hover:` style applied (`board-header.spec.ts`). See [testing](../pages/testing.md) and [web-mode](../pages/web-mode.md).
- **CI**: Release Please and CodeQL failed only on the API rate limit both share; Release Please now runs hourly
  ([release-pipeline](../pages/release-pipeline.md)).
