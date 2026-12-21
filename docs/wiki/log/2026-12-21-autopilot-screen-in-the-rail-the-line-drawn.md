## [2026-12-21] build | Autopilot screen in the rail: the line drawn as a graph

New screen `autopilot` with a rail item right after Source control (ADR 0058) and Go to Autopilot: the line from an
approved card to a merge drawn from `lineGraph(settings, { projectId })` as HTML blocks on a CSS grid with one SVG
overlay of edges routed from the blocks' measured boxes (no graph library). Off stages are dashed and bypassed,
loop-backs run up lanes on the left with their labels, and a resizable inspector (Overview with Open in Settings,
Runs placeholder) sits on the right. Pageview `/autopilot`. Pages: [screen-autopilot](../pages/screen-autopilot.md),
[autopilot](../pages/autopilot.md), [telemetry](../pages/telemetry.md).
