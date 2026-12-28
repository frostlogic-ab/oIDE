## [2026-12-28] build | Autopilot's Open a project button opens the New project dialog

With no projects, "Open a project…" on [Autopilot](../pages/screen-autopilot.md#past-runs) called `projects.open` itself
and dropped the error, so picking a plain folder, or any folder without git installed, did nothing visible. It now opens the
[New project dialog](../pages/new-project.md) on Open folder, as Source Control's button does; the dialog explains both cases.
No new telemetry: a project opened, or failing to open, is already counted in main, whichever button led there.
