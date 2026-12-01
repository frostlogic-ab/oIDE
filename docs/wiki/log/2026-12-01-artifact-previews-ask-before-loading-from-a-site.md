## [2026-12-01] decision | Artifact previews ask before loading from a site

Artifact previews no longer fail silently on web assets. When a page is blocked from an https site
(a web font, a CDN image, a script), the open view asks *This preview wants to load content from
`<host>`* with Deny, Allow once (this view) and Always allow (every artifact, listed in Settings ›
Privacy). Main serves each artifact with its own CSP (`artifactCsp`) and lets only allowed hosts past
the desktop session's no-network proxy ([ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)).
New telemetry event `artifact_host_answered`. Updated [artifacts](../pages/artifacts.md),
[screen-artifacts](../pages/screen-artifacts.md), [screen-settings](../pages/screen-settings.md),
[security](../pages/security.md), [desktop-shell](../pages/desktop-shell.md),
[web-mode](../pages/web-mode.md) and [telemetry](../pages/telemetry.md).
