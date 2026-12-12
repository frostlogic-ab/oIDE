## [2026-12-12] decision | Export a design as a video made by an agent

ADR 0052: a design leaves oIDE as a short product video made by the user's own `claude` CLI (Remotion, a local
Kokoro voice) in an empty scratch folder. It is the one artifact-bound agent on the Wall (an exception to ADR 0017's
2026-12-07 amendment), stays until the user archives it, and every delivery is a new numbered take. The shared
contract landed in `@oide/protocol`: `video-export.ts` (options, limits, take state on `AgentSummary.videoExport`,
the brief, the finish input), `artifacts.exportVideo` (main answers `unavailable` until the service lands) and three
telemetry events. `Id` moved to a leaf `id.ts` so `agent.ts` can import the video contract without a cycle.
Pages: [video-export](../pages/video-export.md) (new), [protocol](../pages/protocol.md),
[telemetry](../pages/telemetry.md), [index](../index.md).
