## [2026-12-13] build | Focus: comment on a take at a moment, with its frame

Replying "make the intro shorter" in the composer loses *where* in the video the person means. The take player in
Focus now has **Comment here** (and `C`): it pauses, grabs the frame on screen (a JPEG at most 1280 px wide; the
player loads with `crossOrigin="anonymous"`, and once more without it should that fail) and opens an editor pinned
at `m:ss`. Comments show as markers on a thin timeline (click seeks) and as a list with time, frame, text, Edit and
Delete; **Send to agent** sends them as one numbered message ("Comments on take 2: 1. At 0:06: … [frame 1]") with the
frames as image attachments, and clears them only once it went out. The video export brief says how such comments
come. New renderer event `artifact_video_comments_sent { comments, withFrames }`.

Pages: [screen-focus](../pages/screen-focus.md#comment-on-a-take), [video-export](../pages/video-export.md),
[telemetry](../pages/telemetry.md).
