## [2026-12-13] build | Focus plays each finished video take under the agent's delivery

A video export agent's takes now play in the app. In Focus, each finished `video_export_finish` whose result is
`{ "ok": true, "take": n }` (`videoTakeOf` in `model/transcript.ts`) reads "Deliver take N" and has a `TakePlayer`
under it: a `<video preload="metadata">` on `oide-video://<agentId>/take-<n>.mp4`, sized to the take's aspect, the
take line, Open large (a dialog) and Show in folder. A failed attempt gets no player; a take whose file cannot load,
or web mode (no scheme), says "This take is no longer in *folder*." One take plays at a time. The Wall tile and the
box above the Focus composer (`VideoTakes.tsx`) get Play on every take, opening the same dialog. The dev mock bridge
plays one bundled 1-second MP4 for every take (`setSampleTakeUrl`; `?video=demo` has a transcript with two takes).
New renderer telemetry event `artifact_video_take_played` (take bucket, `focus` or `wall`). The video export e2e
checks both players in Focus load metadata. Pages: [screen-focus](../pages/screen-focus.md),
[screen-wall](../pages/screen-wall.md), [video-export](../pages/video-export.md), [telemetry](../pages/telemetry.md).
