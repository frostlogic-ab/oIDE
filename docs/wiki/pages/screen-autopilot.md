# Autopilot screen

The Autopilot line as a low-code view: the stages an approved card goes through to a merge, who runs each, the
settings that shape them, and where work goes back, drawn as blocks and arrows. Opened from the rail (**Autopilot**,
right after Source control; [ADR 0058](../../adr/0058-autopilot-screen-in-the-rail.md)) or *Go to Autopilot* in the
command bar. Route `autopilot { node?, tab? }`: `node` is the selected stage (a `LineNode`), `tab` the inspector's
tab (`overview` by default, `runs`). Selecting a stage or a tab replaces the route, so Back leaves the screen. It has
no design screen in [raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Autopilot/` (`index.tsx`, `LineGraph.tsx`, `Inspector.tsx`, pure layout
and edge routing in `graph.ts`). The model is `lineGraph(settings, { projectId, checksCount, humanPathsCount })` from
`packages/protocol/src/autopilot-line.ts` ([autopilot › The line as a graph](autopilot.md#the-line-as-a-graph)).

## What it shows

- **Scope**: the header's project-scope switcher (shared with the Wall, Files and Source control). With one project the
  Landing chip names its landing mode (Manual, Pull request, Merge into main), Checks counts its accepted
  `.oide/checks.json` commands (trusted projects) and Needs you counts the paths that need a person. With All projects
  the Landing chip reads *Per project*.
- **The line**, top to bottom: Approved → Dispatch → Setup → Build → **Gate** (a group box: Checks, then Review) →
  Verified → Landing → Shipped, with Needs you beside the gate and Closed beside Shipped. Each stage is a block with its
  icon, title, who runs it (You, Autopilot, oIDE, "Builder agent · Claude Code", "Reviewer agent · Codex") and its
  chips (usage ceiling, starts per day, review limit, gate reserve, techniques, budget, landing mode).
- **Off stages**: a stage the settings switch off (Review with the reviewer off, Checks with checks off) is dimmed and
  dashed with an Off tag; the forward edge goes around it on the right (Checks → Verified) and it sends nothing back.
- **Edges**: solid for the way work goes, dashed for the way back. Send-backs (Checks or Review → Build, "at most N
  rounds") share one lane up the left; the landing retry ("Conflicts or a failed re-check") runs in the lane outside
  it; labels read up along their lane. Hand-overs to Needs you and closes turn across to the side column; Needs you's
  answer to Build runs up beside it. Edges touching the selected stage are drawn in the accent.
- **Live**: the screen reads the settings store, so a change in Settings or another window redraws it at once.
  Nothing new is stored.

## Inspector

A right side panel (resizable, `PANELS.autopilotInspector`, width in `settings.ui.panelWidths`) with tabs:

- **Overview**: with nothing selected, a short introduction to the line. With a stage, its title, why it is off (when
  it is), what it does in a sentence or two, who runs it, its chips, and **Open in Settings** on the block that shapes
  it (`LINE_SETTINGS` in `graph.ts`: Dispatch and Build → Agents › Autopilot; Checks, Review and Verified → Agents ›
  Verify; Needs you → Permissions › Human paths; Landing and Shipped → the project's Landing block, or the Projects
  section with All projects). Checks also offers *The project's checks* (the project's Checks block) with a project.
  Back from Settings returns to the line with the stage selected.
- **Runs**: a placeholder until past runs per stage are wired.

## Drawing

HTML blocks laid out by CSS grid (a lane column on the left sized by `laneRoom`, the main column, a gap, the side
column); the edges are one SVG overlay. `LineGraph` measures every block relative to the graph (`ResizeObserver` on
the graph and each block) and `routeEdges(edges, boxes)` turns the boxes into paths: forward edges bottom to top,
edges around an off stage on the right, hand-overs across to the side column, loop-backs up lanes on the left (one
lane per target and kind, the longest outermost, so no lane crosses another's entry). Where several edges leave or
enter one side of a block they are spread along it. No graph library. The graph scrolls inside its own area when the
window is narrow or the inspector is dragged wide.

## Accessibility

Every stage is a real `<button>` in flow order (`flowOrder`) named "Title, run by …, chips…, off"; the selected one
has `aria-current`. Arrow keys move focus along the flow (Down/Right next, Up/Left previous, Home, End); Enter or a
click selects. The gate is a `group` named Gate. A list only screen readers see names every edge ("Checks sends work
back to Build, at most 3 rounds"; `edgeSentence`).

## Telemetry

The `/autopilot` pageview only ([telemetry](telemetry.md)); no event yet.

## Tests

`screens/Autopilot/graph.test.ts` (flow order, arrow keys, a forward edge's path, a loop-back's path and label, the
bypass around an off Review, edge sentences) and `Autopilot.test.tsx` (buttons in flow order, Review off and Overview
saying so, turning the reviewer on in the store redraws it, Open in Settings on Checks → `verify`, the Runs
placeholder). `components/frame/Rail.test.tsx` checks the rail item's place, `aria-current` and Back.
