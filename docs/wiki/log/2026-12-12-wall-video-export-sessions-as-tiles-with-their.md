## [2026-12-12] build | Wall: video export sessions as tiles with their takes

A video export agent (`purpose: 'video-export'`, ADR 0052) is now a Wall session although it carries its design's
`artifactId`: `onWall` is `!isArtifactConversation(a)`, so it has a tile, counts in All, Needs you and the filters,
and J / K / N reach it. The tile's place label is "video" and, between turns with a take or a failure, its body is
the new `VideoTakes` (design title, length · aspect · voice, latest take with Show in folder, earlier takes behind a
disclosure, the last failure in red); Focus shows the same above its composer. The reply box asks "Ask for changes to
the video…". No Review diff, PR, Push or Commit buttons. Archive asks first and names the folder the takes stay in.
The Archived view lists it (store `listArchived`), the design's History, the rail's Artifacts item and the grid's
dots leave it out, and its notifications and toasts open Focus. Pages: [screen-wall](../pages/screen-wall.md),
[artifacts](../pages/artifacts.md), [video-export](../pages/video-export.md).
