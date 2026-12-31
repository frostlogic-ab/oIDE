## [2026-12-31] build | Skip setup is remembered before setup's screen has loaded

Only the drawn setup screen saved that setup was left (`useSetupVisit`), so Skip setup in the frame's top bar was forgotten while
the screen loaded or after it failed, and the Setup tab did not show until the next start. `leaveSetup` now saves the step of the
route as visited, and `left`, when the screen is not there to do it. With the screen drawn there is still one `setup.update`.
Telemetry is unchanged: only the screen sends `setup_left`. Page: [setup](../pages/setup.md#the-screen).
