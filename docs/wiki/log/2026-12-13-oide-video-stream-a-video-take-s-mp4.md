## [2026-12-13] build | oide-video: stream a video take's MP4 to the app window

Main registers a third privileged scheme, `oide-video://<agentId>/take-<n>.mp4` (`services/video-take.ts`, beside
`oide-artifact`/`oide-ext` in `electron-platform.ts`), so Focus can play a saved take. The URL names only an agent and
a take number; `ArtifactVideoExportService.takeFile` maps them to `video.mp4` of a take recorded on that agent (live or
archived, through the archived row's summary) after `realpath` and an MP4 check. GET only, one Range at a time (206,
416), streamed with `createReadStream`, CORS only for the app's own origin. The app CSP gains `media-src oide-video:`
and nothing else. The contract exports `VIDEO_TAKE_SCHEME`, `videoTakeUrl` and `parseVideoTakeUrl`; the renderer's
`takeVideoUrl` is undefined in web mode and with the mock bridge. ADR 0052 has a short amendment. Pages:
[video-export](../pages/video-export.md), [security](../pages/security.md).
