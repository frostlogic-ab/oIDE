## [2026-12-13] build | Video export: the agent writes video/scenes.json and every take records its scenes

To let the user go through a take scene by scene and comment on each one, oIDE now knows where each scene starts and
ends and what it shows. `@oide/protocol` gains `VideoScene` / `VideoScenes` (strict; 1 to 30 scenes, in order, never
overlapping, ids unique slugs), `checkVideoScenes` (adds "the last scene ends within the take's length + 10%"),
`videoTime`, `VIDEO_SCENE_LIMITS`, `VIDEO_EXPORT_PATHS.scenes` (`video/scenes.json`) and `scenes?` on
`VideoExportTake`. The brief asks the agent to write `video/scenes.json` from the storyboard and the final timings
before every render, to keep scene ids stable across takes, and explains the comment format
("Take 2 · Scene `sign-in` (0:04–0:09) · at 0:06: …"). Main's `finish` reads the file (inside the scratch folder,
at most 64 KB), checks it against the larger of the MP4's own length (`mvhd`) and the requested one, writes it to
`take-<n>/scenes.json` and records it on the take; an invalid file never fails the take: the tool result carries
`scenesProblem` and tells the agent what to fix. `artifact_video_take` gains `scenes` [valid, invalid, missing].
fake-claude's `video-export` scenario writes 3 scenes. Pages: [video-export](../pages/video-export.md),
[telemetry](../pages/telemetry.md).
