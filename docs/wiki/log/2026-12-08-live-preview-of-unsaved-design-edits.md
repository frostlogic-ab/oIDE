## [2026-12-08] build | Live preview of unsaved design edits

A design's preview used to show only the saved version ("Showing v3. Save to refresh the
preview."), so each hand edit to a colour or margin cost a Save and a new version in History. Now
Code and the Files panel's editor send the unsaved text to main (`artifacts.previewDraft`, about
400 ms after typing stops). Main keeps it in memory only, for a text file of the current version,
and serves it under `oide-artifact://<id>/__oide/draft/…`. Every other file there comes from disk
with the same CSP and scripts. The Viewer's preview loads that URL and reloads on each new draft,
keeping the scroll position (the picker's new `oide-scroll` / `oide-scroll-to`). Its notice reads
"Previewing your unsaved changes." Comment stays off on a draft because pins point at the saved
version's elements. Drafts are dropped on save, discard, close, any new version and quit.

The drafts sit behind a separate URL prefix, not the plain URL, so grid thumbnails, the comment
pane and Review's design compare keep rendering the saved version. `artifact_design_check` gained
an optional `draft` boolean.

Pages: [../pages/artifacts.md](../pages/artifacts.md) (IPC, Preview),
[../pages/screen-artifacts.md](../pages/screen-artifacts.md) (editors table, Comment, data flow,
Gaps, Tests), [../pages/telemetry.md](../pages/telemetry.md).
