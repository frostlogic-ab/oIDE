## [2026-12-12] build | Export video of a Personal design asks which project the agent runs under

`artifacts.exportVideo` takes an optional `projectId` (card c_1tva0njrsn): `ArtifactVideoExportService.start` already
answered `needs_project` for a design without an open project, but the strict input had no way to answer it, so a
Personal design could never be exported as a video. The handler passes it on; the Export video dialog shows **Run
the agent under** after a `needs_project` answer and sends the chosen project. Pages:
[video-export](../pages/video-export.md), [artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md).
No telemetry change: `artifact_video_export_started` already counts a start, from main, whichever project it runs
under.
