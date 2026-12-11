## [2026-12-11] build | Plan the build waits for the board just picked

In a design's Plan the build… dialog, picking another board showed it at once while the dialog still
held the previous one until the read came back, so a quick Start planned on the board the person had
just left. Start planning, Ctrl+Enter and Changes since now wait for the read, the Board select says
"Reading the board…", and the goal and context are kept. A unit test holds the board's read.
See [screen-artifacts › Plan the build](../pages/screen-artifacts.md#plan-the-build).
