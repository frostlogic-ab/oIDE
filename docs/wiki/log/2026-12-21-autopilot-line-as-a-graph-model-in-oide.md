## [2026-12-21] build | Autopilot line as a graph model in @oide/protocol

New pure module `packages/protocol/src/autopilot-line.ts`: the line's stages (`LINE_NODES`, `LineNode`), its edges
(`LINE_EDGES`: flow, send_back, hand_over, feedback, retry, close), `lineGraph(settings, opts)` (which stages are off,
who runs each, the chips and the send-back labels the settings make) and `lineNodeOf(summary)` (the stage a live
branch agent is in). `reviewingCli` moved there from the board readiness panel, which imports it back. The upcoming
Autopilot screen draws the graph; main counts past runs per stage. See
[autopilot › The line as a graph](../pages/autopilot.md#the-line-as-a-graph).
