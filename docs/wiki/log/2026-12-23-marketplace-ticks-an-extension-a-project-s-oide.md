## [2026-12-23] build | Marketplace ticks an extension a project's .oide/extensions.json turns on

The detail panel's "Enabled for" boxes read the installed record only, so a project whose trusted
`.oide/extensions.json` turns an extension on showed it as off while its agents got the tools. Each
box now follows `extensions.enabledFor` for its project, read again when a box, the extensions, the projects
or their trust change. A project that has not answered shows a disabled dash, and a failed read is said under the boxes
with Try again. `enabledIn` is gone from `model.ts`. No new telemetry: what a click does is unchanged.

Pages: [screen-marketplace](../pages/screen-marketplace.md), [extensions](../pages/extensions.md).
