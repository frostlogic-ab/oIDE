## [2026-12-28] build | Trust links open the project they are about

Card c_rpnjajfpis. "Trust this project…" on a board and in Review opened Settings › Projects without a project, so with several
projects the person had to find the right one.

- `openProjectSettings` moved from the Autopilot screen to `lib/projectSettings.ts`. The Autopilot bar, Review's Verification and
  "Checks oIDE ran", and the landing hold's buttons use it ([project panels](../pages/screen-settings.md#project-panels)).
- The native trust question said "in the project menu"; it now says Settings › Projects.
- Settings › Agents' two links to the projects are about no single project, so they stay.
- Found, not changed: the native question shows only when a project is first opened. Ticking Trusted in Settings asks nothing.
  Proposed as card c_xoerhw8pqq.
- No telemetry event: the links lead to the same section as before, and trust itself is unchanged.
