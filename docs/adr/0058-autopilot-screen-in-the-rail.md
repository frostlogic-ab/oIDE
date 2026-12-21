# ADR 0058: Autopilot screen in the rail

- Status: accepted
- Date: 2026-12-21
- Departs from: the left rail of the Mission Control canvas (`docs/wiki/raw/design/`), which has Agents, Artifacts,
  Files and Source control at the top; builds on the line as a graph model (`packages/protocol/src/autopilot-line.ts`,
  wiki autopilot.md › The line as a graph)

## Context
Autopilot takes an approved card through dispatch, setup, a builder, the verification gate and landing to a merge.
How that line behaves is spread over many settings (Settings › Agents › Autopilot and Verify, Permissions › Human
paths, Projects › Landing and Checks) and the board's readiness panel. People asked for one place that shows how
agents operate as a low-code view: the stages, who runs each, the settings that shape them, and where work goes back,
as blocks and arrows rather than a page of switches. The canvas has no such screen.

## Decision
Add a screen `autopilot`, titled Autopilot, with its own rail item right after Source control (a new stroke icon in
the canvas's style) and Go to Autopilot in the command bar. It draws `lineGraph(settings, { projectId })` for the
window's project scope from the live settings store: HTML blocks laid out with CSS grid and the edges in one
hand-drawn SVG overlay routed from the blocks' measured boxes. No graph library is added. A resizable inspector shows
the selected stage (what it does, who runs it, its chips) and opens Settings on the block that shapes it.

The screen shows (and later edits) the same settings Settings does: nothing new is stored, and Settings stays the
place every switch lives.

## Consequences
- The rail has five top items instead of the canvas's four; the screen follows the design system, not new tokens.
- One more pageview path, `/autopilot` (`TELEMETRY_SCREENS`); no new event.
- Past runs per stage (the inspector's Runs tab) and editing a stage in place are later cards; they read and write the
  same model and settings.
