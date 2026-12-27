## [2026-12-27] build | Readiness: the Merge station opens a control that exists

Under Manual, the Merge station's "Turn on…" opened Settings where the auto-merge switch is not drawn (it is only
drawn under Pull request, or when left on from before). [autopilot](../pages/autopilot.md#setup-readiness):

- Manual: "Choose how work lands…" opens How work lands, and a second line says to choose Pull request first.
- Pull request: "Open Ask the forge to merge" opens the auto-merge switch (was "Turn on…" / "Edit…").
- Untrusted project: Landing and Merge offer no action when off, since Settings draws neither control until the
  project is trusted; Project's "Trust this project…" is the way in.

`ProjectLanding.test.tsx` follows the actions that open a Settings block into the real Settings screen and checks the
control is there.
