## [2026-12-12] build | Export a design as a video

Main's video export service (`apps/desktop/src/main/services/artifact-video-export.ts`, ADR 0052) is in place, so
Export video… now starts a session instead of answering `unavailable` (web mode still does, through `Platform.web`).

- `artifacts.exportVideo` refuses like Export (only a design with files, not while retrieved), refuses a repo design
  of an untrusted project (SEC-26) and needs an open project; then the native folder dialog (a cancel spawns
  nothing). It stages `design/`, `assets/screens/` (each HTML page at half the frame size with `scale: 2`, a failed
  page named in the brief) and, with a voice, `tools/speak.mjs`, spawns the video export agent with the brief, and
  copies the staging into its scratch folder when AgentsService makes it at launch (`prepareArtifactFolder`).
- `video_export_finish` is now offered: every ok take is checked (realpath inside the scratch folder, a regular
  MP4 file within 500 MB) and copied exclusively into a new `take-<n>/` of `<picked>/<slug>-video` (or `(2)`, …),
  with the storyboard, README and the Remotion project without installs, renders and caches.
- The session's state is the agent's `videoExport` (now with `picked`, the chosen folder), so takes keep numbering
  after a restart and `artifacts.revealExport` accepts any recorded take. Only the user's archive ends a session;
  it deletes no take.

Pages: [artifacts](../pages/artifacts.md) (Export › Export video…), [video-export](../pages/video-export.md).
Test: `test/integration/artifact-video-export.test.ts`.
