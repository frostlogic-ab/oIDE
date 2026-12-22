## [2026-12-22] build | Spawn, Focus and Autopilot's allow list show extensions a project's file turns on

Main gave agents the tools of extensions that only a trusted project's `.oide/extensions.json` turns on, but the renderer
worked out "on for the project" from the installed records, which do not say so. Spawn left them unticked, Focus's Agent
tools left them out, and Autopilot's allow list did not offer them, so Only these dropped them.

The new read-only command `extensions.enabledFor` answers the ids from `registry.enabledFor`, and one hook,
`useProjectExtensions`, replaces the renderer's own rule in the three places. Spawn's last selection still wins. A failed
read shows the allow list's load error. This removes the known limit of
[the allow list's entry](2026-12-22-autopilot-s-agents-can-be-limited-to-chosen.md). No new telemetry: nothing new to count.

Not changed: panels and host code still need the extension on in oIDE itself (extensions.md, Gaps).

Pages: [extensions](../pages/extensions.md), [autopilot](../pages/autopilot.md#the-extensions-a-start-may-use),
[screen-spawn](../pages/screen-spawn.md), [screen-focus](../pages/screen-focus.md).
