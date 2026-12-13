## [2026-12-13] build | Focus: step through a take scene by scene and comment on each screen

Scrubbing a timeline is too coarse when a person wants to go through a video screen by screen. A take that recorded
valid scenes (`video/scenes.json`) now shows a **scene strip** under its player in Focus: one chip per scene with its
title and `m:ss–m:ss`, the one playing highlighted as the take plays; a chip seeks to its start and pauses, and
**Previous / Next scene** and `[` / `]` step through them. The **Scenes** toggle opens one row per scene with a frame
from its middle (grabbed from a second, hidden `<video>`, so the person's place never moves), the on-screen copy,
narration and screen, the scene's comments and a comment box. Every comment made inside a scene carries its `sceneId`
in the same `videoComments` store, and the message names it by its stable id, title and range
(`1. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): …`); the video brief describes that line. A take
without scenes shows neither the strip nor the toggle. `artifact_video_comments_sent` gains `withScenes`.
`?video=demo` gives take 2 five scenes.

Pages: [screen-focus](../pages/screen-focus.md#step-through-a-takes-scenes), [video-export](../pages/video-export.md#a-takes-scenes),
[telemetry](../pages/telemetry.md).
