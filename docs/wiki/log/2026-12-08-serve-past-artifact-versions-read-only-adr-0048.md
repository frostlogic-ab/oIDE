## [2026-12-08] decision | Serve past artifact versions read-only (ADR 0048)

History's view of a past design version rendered only the entry's HTML through `srcdoc` (no scripts,
no relative files) and a notice for React designs. Main now serves version n's snapshot read-only at
`oide-artifact://<id>/__oide/v/<n>/<path>`: `ArtifactStore.versionSnapshot` resolves `.versions/<n>/`
and the entry that version had, and each file passes `isSafeArtifactPath` and `fileInsideFolder` (the
SEC-17 / SEC-32 checks, extracted from `resolveArtifactUrl`) with links refused. Same CSP, frame
scripts and React page as the current version. `artifacts.previewUrl` takes an optional `version`
(`invalid_input` for 0 or unknown), and the detail pane's History view loads that URL, so multi-file
and React past versions render as they looked. [ADR 0048](../../adr/0048-serve-past-artifact-versions-read-only.md);
pages: [artifacts](../pages/artifacts.md),
[screen-artifacts](../pages/screen-artifacts.md). No telemetry: there is no History event today and
viewing a past version answers no new product question.
