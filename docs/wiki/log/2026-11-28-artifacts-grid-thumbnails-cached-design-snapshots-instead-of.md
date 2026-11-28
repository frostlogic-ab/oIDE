## [2026-11-28] build | Artifacts grid thumbnails: cached design snapshots instead of live frames

The Artifacts screen (and the Wall's Artifacts aside) was slow with many or big artifacts: every
visible design card mounted a live sandboxed preview (React designs compiled their JSX in each), every
doc, board and whiteboard card read its whole file, and `artifacts.previewUrl` read the whole entry
file (plus versions and uses) just to build a URL.

Now `artifacts.thumbnail` (`services/artifact-thumbnails.ts`) answers each card: a design is a JPEG
main renders once per version in a hidden, offscreen, sandboxed window and caches under
`<userData>/artifact-thumbnails/` (one snapshot at a time, failures not retried for that version); a
doc is its first 6 KB (`ArtifactStore.readHead`); a board or whiteboard its JSON up to 1 MB. The
renderer caches results per version for the session. `artifacts.previewUrl` reads only the index.
`ARTIFACT_CSP` now starts with `sandbox allow-scripts`, so the top-level snapshot page is as confined
as the iframe. New telemetry event `artifact_thumbnail_rendered`.

Pages: [artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md),
[screen-wall](../pages/screen-wall.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md).
