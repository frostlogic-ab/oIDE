# Autopilot screen

The Autopilot line as a low-code view: the stages an approved card goes through to a merge, who runs each, the
settings that shape them, and where work goes back, drawn as blocks and arrows. Opened from the rail (**Autopilot**,
right after Source control; [ADR 0058](../../adr/0058-autopilot-screen-in-the-rail.md)) or *Go to Autopilot* in the
command bar. Route `autopilot { node?, tab?, range?, by? }`: `node` is the selected stage (a `LineNode`), `tab` the
inspector's tab (`overview` by default, `runs`), `range` the past runs' range (a `UsageRange`, `7d` when absent),
`by: 'any'` past runs anyone started (Autopilot's only when absent). Selecting a stage or a tab replaces the route, so
Back leaves the screen; choosing a range or a starter pushes it, so Back restores the one before. It has
no design screen in [raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Autopilot/` (`index.tsx`, `LineGraph.tsx`, `Inspector.tsx`, pure layout
and edge routing in `graph.ts`, past runs and live agents in `runs.ts`). The model is `lineGraph(settings, { projectId, checksCount, humanPathsCount })` from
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
- **Edges**: solid for the way work goes, dashed for the way back. Each loop-back from the main column runs up a lane of
  its own on the left, shortest inside: Checks → Build, Review → Build (both "at most N rounds" until past runs give
  them a count), the landing retry ("Conflicts or a failed re-check") outermost; labels read up along their lane. Hand-overs to Needs you and closes turn across to the side column; Needs you's
  answer to Build runs up beside it. Edges touching the selected stage are drawn in the accent.
- **Live**: the screen reads the settings store, so a change in Settings or another window redraws it at once.
  Nothing new is stored.

## Past runs

At the top: a range control (7 days, 30 days, Year) and Started by (Autopilot | Anyone). The screen loads
`autopilot.runs { range, projectId, startedBy }` ([autopilot › Past runs](autopilot.md#past-runs)) for the scope's
project (every project with All projects), again on a change of either, on `autopilot.changed` and on
`agents.archived`. While it loads the previous numbers stay, dimmed, with `aria-busy` on the graph and a spinner by
the controls, as on [Usage](screen-usage.md).

- **Above the graph**: "N merged · N discarded · N archived without a merge · N still open".
- **On each stage**: "12 runs · median 14m" (`nodeStatText`; the milestones Approved, Verified, Shipped and Closed show
  only their count), also in the button's name. A quiet accent fill (`timeFill`, at most 22% accent over the card)
  follows the stage's share of the time the listed runs spent on the line, relative to the largest share, so the
  bottleneck stands out; never a status colour, and not on an off or the selected stage.
- **On each edge**: its count (`edgeCountText`): "N runs" on a forward edge, "Sent back · 7", "Handed to you · 2",
  "Your feedback · 3", "Retried · 1", "Closed · 1". Checks' and Review's send-backs are separate lanes; the rounds of
  runs recorded before the step that sent them back was (`sentBack.unknown`, summed over the listed runs) go on one
  more lane from the gate, "Sent back (step not recorded)" (`UNRECORDED_EDGE`). Edges no run took in the range are
  thin, with no count; edges runs took that the settings no longer draw (Review's, with the reviewer turned off since)
  are drawn anyway, so no count is lost. The screen-reader edge list adds the count, or "not taken".
- **Empty states**: no project open → "Open a project to see its line" (with Open a project…) instead of the line;
  no runs in the range → "No Autopilot runs in the last 7 days" (30 days, the last year; "No runs" with Anyone) with
  **Switch Autopilot on for a board…** (opens Artifacts), the line still drawn.

## Live agents

Each branch agent at work in the scope shows as a small marker on its stage (`lineNodeOf` from `@oide/protocol`, read
from the agents store, so markers move as agents do), coloured by status: running green, needs you amber, review
blue, error red (queued and paused grey). A marker is a real `<button>` named "Title, Status" in a list named "Agents
in Build"; hover and keyboard focus show the same in a tooltip; a click opens the agent in Focus. A stage shows five
markers at most, then "+N".

## Inspector

A right side panel (resizable, `PANELS.autopilotInspector`, width in `settings.ui.panelWidths`) with tabs:

- **Overview**: with nothing selected, a short introduction to the line. With a stage, its title, why it is off (when
  it is), what it does in a sentence or two, who runs it, its chips, and **Open in Settings** on the block that shapes
  it (`LINE_SETTINGS` in `graph.ts`: Dispatch and Build → Agents › Autopilot; Checks, Review and Verified → Agents ›
  Verify; Needs you → Permissions › Human paths; Landing and Shipped → the project's Landing block, or the Projects
  section with All projects). Checks also offers *The project's checks* (the project's Checks block) with a project.
  Back from Settings returns to the line with the stage selected. With past runs, a **Past runs · the last 7 days**
  block: runs, median and 90th percentile time and its share of the lead time (timed stages), and the loops that
  leave it with their counts ("Sent back · 3", "Handed to you · 1").
- **Runs**: a placeholder until past runs per stage are wired.

## Drawing

HTML blocks laid out by CSS grid (a lane column on the left sized by `laneRoom`, the main column, a gap, the side
column); the edges are one SVG overlay. `LineGraph` measures every block relative to the graph (`ResizeObserver` on
the graph and each block) and `routeEdges(edges, boxes)` turns the boxes into paths: forward edges bottom to top,
edges around an off stage on the right, hand-overs across to the side column, loop-backs up lanes on the left (one
lane per edge, the longest outermost, so no lane crosses another's entry). A count sits beside its edge's vertical
run (above the first leg of an edge across), on a ground-coloured halo so it reads over other lines. Where several edges leave or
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

`screens/Autopilot/graph.test.ts` (flow order, arrow keys, a forward edge's path, each loop-back's lane and label,
past runs' counts on the edges and the unrecorded lane, the bypass around an off Review, edge sentences) and
`Autopilot.test.tsx` (buttons in flow order, Review off and Overview saying so, turning the reviewer on in the store
redraws it, Open in Settings on Checks → `verify`, the Runs placeholder; with a mocked `autopilot.runs`: Build reads
"3 runs · median 40m", Checks → Build "Sent back · 2", the outcomes, the overview's numbers and loops, 30 days asks
for `30d` and Back restores 7 days, Anyone, the empty state with the line drawn, no project; live markers on Build
named by title and status, moving to Checks, a click opening Focus). `components/frame/Rail.test.tsx` checks the rail item's place, `aria-current` and Back.
