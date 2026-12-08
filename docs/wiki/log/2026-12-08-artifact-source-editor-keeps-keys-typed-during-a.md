## [2026-12-08] build | Artifact source editor keeps keys typed during a render

The macOS E2E "edit a doc artifact in Monaco and save it as version 2" lost the end of the typed line
("with **jitter**.") on both attempts of some runs. The cause was in the app, not in the test.
`SourceEditor` synced its `value` prop into the Monaco model in a passive effect. Monaco types through
EditContext `textupdate` events, which React renders at default priority, so a key could land between
a render's commit and its effect. The effect then wrote that render's now-stale value over the model,
which dropped the key and moved the cursor. A slow runner hit this often enough to fail the test.

The sync is now a layout effect, and the editor skips any value it reported itself through `onChange`
(an echo of typing, even when it is behind the model). A value from elsewhere still replaces the model:
another version, Discard. `SourceEditor.test.tsx` covers both cases. The E2E also waits for "jitter" in
the editor before it switches to Preview. No telemetry change: this is a correctness fix with no
product question behind it.

Pages: [screen-artifacts](../pages/screen-artifacts.md).
