## [2026-12-12] build | E2E: export a design as a video with fake-claude, and the real-render checklist

Export video now has an end-to-end test in Electron: `e2e/artifact-video-export.spec.ts` goes from the design's
Export video… dialog (15 s, 9:16, a voice with a sample played, Faster) to the Wall tile, take 1 on disk and in a
toast, a reply from the tile for take 2 (take 1's files hash the same), the tile staying on the Wall until Archive,
and Archive keeping both takes. A second test covers the failing agent: its reason in a toast and on the tile, and no
folder. fake-claude plays the agent with two new scenarios, `video-export` (named by a tag in the goal, then kept
for the session) and `video-export-fail`. The render is `fixtures/video-sample.mp4`, a real 1.6 KB H.264 MP4 recorded
once by `make-video-sample.mjs` with Electron's MediaRecorder. A real Remotion render with a Kokoro voice can't run in
CI, so it is a manual checklist on Windows and macOS, including a follow-up take and a take after a restart. The test
found a bug: a click on the tile's "N earlier takes" disclosure opened Focus. `summary` is now one of the tile's
controls. Pages: [artifacts](../pages/artifacts.md) (Checking a real render), [testing](../pages/testing.md),
[video-export](../pages/video-export.md), [screen-wall](../pages/screen-wall.md).
