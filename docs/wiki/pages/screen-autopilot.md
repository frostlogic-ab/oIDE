# Autopilot screen

The Autopilot line as a low-code view: the stages an approved card goes through to a merge, who runs each, the
settings that shape them, and where work goes back, drawn as blocks and arrows. Opened from the rail (**Autopilot**,
right after Source control; [ADR 0058](../../adr/0058-autopilot-screen-in-the-rail.md)) or *Go to Autopilot* in the
command bar. Route `autopilot { node?, tab?, range?, by? }`: `node` is the selected stage (a `LineNode`), `tab` the
inspector's tab (`overview` by default, `runs`), `range` the past runs' range (a `UsageRange`, `7d` when absent),
`by: 'any'` past runs anyone started (Autopilot's only when absent). Selecting a stage or a tab replaces the route, so
Back leaves the screen; choosing a range or a starter pushes it, so Back restores the one before. The Runs tab adds
`through` (a stage), `took` (an edge id) and `runId` (the traced run, an agent id; selecting a run pushes the route, so
Back shows the line without it and Forward selects it again; see [Runs](#runs)). It has
no design screen in [raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Autopilot/` (`index.tsx`, `BoardStates.tsx`, `LineGraph.tsx`, `LineColumn.tsx` (the line on a phone), `Inspector.tsx`, `RunsTab.tsx`, pure layout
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

## Is it on, and why it waits

Under the heading (`BoardStates.tsx`), for the scope's project, or every project with All projects:

- **On for a board**: "Autopilot is on", then one line per board with it on: the board's name, a link that opens it, and
  its state in the board header's words (`autopilotLineFromStatus`, as the status bar's popover: "Next: <card> · waiting for
  a free slot", "Holding: plan usage above 80%", "Nothing to start: …"), amber while it holds on something a person can act
  on. The tooltip has the reason with its number (`autopilotLineTip`), as on the board. Held boards come first
  (`autopilotGroups`); with All projects each line also names the project.
- **Paused**: "Autopilot is paused on every board" with **Resume** (`autopilot.pause`, every board: the same switch as the
  status bar's); the lines read "Paused · next: <card>".
- **Off for every board of the scope**: "Autopilot is off for this project. Open a board to switch it on:" and the
  project's boards (`artifacts.list`, read again on `artifacts.changed`); a click opens that board, whose header has the switch.
  A board that belongs to no project is not offered, since Autopilot can't work on it.
- **No board**: "Autopilot works through the cards you approve on a board." and **Create a board…** (`CreateBoard.tsx`),
  which opens New artifact with Board chosen ([screen-artifacts](screen-artifacts.md#new-board-from-anywhere)).

It reads the Autopilot store, which `autopilot.changed` keeps current, so the lines change without a reload. Until main has
answered once (`loaded` in the store) it does not say "off"; an answer that fails says "Couldn’t read whether Autopilot is on".

## Past runs

At the top: a range control (7 days, 30 days, Year) and Started by (Autopilot | Anyone). The screen loads
`autopilot.runs { range, projectId, startedBy }` ([autopilot › Past runs](autopilot.md#past-runs)) for the scope's
project (every project with All projects), again on a change of either, on `autopilot.changed` and on
`agents.archived`. While it loads the previous numbers stay, dimmed, with `aria-busy` on the graph and a spinner by
the controls, as on [Usage](screen-usage.md).

- **Above the graph**: "N merged · N discarded · N archived without a merge · N still open".
- **On each stage**: "12 runs · median 14m" (`nodeStatText`; the milestones Approved, Verified, Shipped and Closed show
  only their count), also in the button's name. Dispatch adds its 90th percentile, "82 runs · median 45m · 90th 2.5 d":
  a few cards that wait for days make most of its time, which its median hides. The text wraps rather than being cut. A quiet accent fill (`timeFill`, at most 22% accent over the card)
  follows the stage's share of the time the listed runs spent on the line, relative to the largest share, so the
  bottleneck stands out; never a status colour, and not on an off or the selected stage.
- **On each edge**: its count (`edgeCountText`): "N runs" on a forward edge, "Sent back · 7", "Handed to you · 2",
  "Your feedback · 3", "Retried · 1", "Closed · 1". Checks' and Review's send-backs are separate lanes; the rounds of
  runs recorded before the step that sent them back was (`sentBack.unknown`, summed over the listed runs) go on one
  more lane from the gate, "Sent back (step not recorded)" (`UNRECORDED_EDGE`). Edges no run took in the range are
  thin, with no count; edges runs took that the settings no longer draw (Review's, with the reviewer turned off since)
  are drawn anyway, so no count is lost. The screen-reader edge list adds the count, or "not taken".
- **Empty states**: no project open → "Open a project to see its line" (with Open a project…) instead of the line. The button
  opens the [New project dialog](new-project.md) on Open folder, which says why a folder can’t be opened (not a git
  repository, git not installed);
  no runs in the range → "No Autopilot runs in the last 7 days" (30 days, the last year; "No runs" with Anyone), the line
  still drawn. With Autopilot on for a board in the scope the reason that nothing has started follows it in full ("Plan usage
  84%, ceiling 80%. …"; per board with several; "Nothing starts while Autopilot is paused."). There is no switch-on
  button here: [the lines under the heading](#is-it-on-and-why-it-waits) lead to a board when Autopilot is off.

## Live agents

Each branch agent at work in the scope shows as a small marker on its stage (`lineNodeOf` from `@oide/protocol`, read
from the agents store, so markers move as agents do), coloured by status: running green, needs you amber, review
blue, error red (queued and paused grey). A marker is a real `<button>` named "Title, Status" in a list named "Agents
in Build"; hover and keyboard focus show the same in a tooltip; a click opens the agent in Focus. An agent whose open
request is an `AskUserQuestion` says "Has a question", not "Needs permission" (`asksQuestion`, as on the Wall). One that
the Vault holds (`heldByVault`: its request is open, its turn ended without the answer, or it cannot start before the
unlock) says "Waits for the vault", in amber, as on the Wall, until the summary comes without that wait. A stage
shows five markers at most, then "+N".

## Inspector

A right side panel (resizable, `PANELS.autopilotInspector`, width in `settings.ui.panelWidths`) with tabs:

- **Overview**: with nothing selected, a short introduction to the line. With a stage, its title, why it is off (when
  it is), what it does in a sentence or two, who runs it, its chips, and **Open in Settings** on the block that shapes
  it (`LINE_SETTINGS` in `graph.ts`: Dispatch and Build → Agents › Autopilot; Checks, Review and Verified → Agents ›
  Verify; Needs you → Permissions › Human paths; Landing → Agents › Landing (`agent-landing`); Shipped → the
  project's Landing block, or the Projects section with All projects). Checks also offers *The project's checks* (the
  project's Checks block) and Landing *The project's landing* with a project; Build offers *Techniques*. Dispatch,
  Build, Checks, Review and Landing have a Settings part under their chips (see [Changing the line](#changing-the-line)).
  A selected send-back edge shows "Checks sends back to Build", what a round is, its Settings part and Open in Settings
  (Agents › Verify).
  Back from Settings returns to the line with the stage selected. With past runs, a **Past runs · the last 7 days**
  block: runs, median and 90th percentile time and its share of the lead time (timed stages), and the loops that
  leave it with their counts ("Sent back · 3", "Handed to you · 1"). On Dispatch it also has **Why cards waited**
  (`waitGroups` in `runs.ts`, from `AutopilotRuns.dispatch`): Blocked by another card, Held (with one line per reason:
  Autopilot paused, oIDE closed or computer asleep, …) and Waiting for a slot (`no_slot` and `gate_reserve`), each with
  its share of Dispatch time, its total and its runs, largest first, then **Not recorded** when there is half a minute or
  more of it. With no reason recorded in the range, one sentence says they are recorded from this version on.
- **Runs**: the runs themselves; see [Runs](#runs). In Overview a stage's run count ("3 runs") and each loop's count
  ("Sent back · 2") are buttons that open Runs filtered to them.

## Runs

The inspector's Runs tab (`RunsTab.tsx`) lists the runs `autopilot.runs` returned for the range, scope and Started by,
newest first (by approval, else start). Each row: the card's title (the agent's without a card), its outcome (Merged,
Discarded, Archived, Open), its lead time, its send-backs ("2 send-backs: checks 1, review 1"; conflicts and rounds
not recorded too; `roundsText`), when it started ("Dec 20, 12:04") and, under Anyone, who started it (By Autopilot,
By schedule, By hand). A search field filters by title. With `more` a line says only the newest 200 are listed.

- **From the graph**: a stage's run count in Overview opens Runs filtered to the runs that went through it (a
  removable "Through: Review" chip, route `through`); a loop's count in Overview, or an edge's count on the graph
  (a click), filters to the runs that took it ("Sent back by the review", route `took`; `tookText`). A run goes
  through the stages of its `steps` (and `msByNode`) and takes `<from>-<to>` between consecutive steps; the gate's
  unrecorded rounds take the "step not recorded" lane (`runTrace` in `runs.ts`).
- **A selected run** (route `runId`): the graph highlights the stages it went through (accent border,
  `data-traced`) and the edges it took (accent, heavier; "×2" on a loop taken twice, `edgesWithTrace`) and dims the
  rest; counts and settings labels on edges are hidden meanwhile, and the screen-reader edge list says "taken 2 times
  by this run" or "not taken by this run". The panel shows the run: title, outcome, lead time, send-backs, and its
  timeline from `steps`, one line per step ("Checks · 12:04 · 6m"; "· sent back", "· handed to you" for a step
  entered by a loop; the Dispatch step lists its own reasons and times, "Blocked by another card · 2 h"), then the gate's end ("Gate: verified") and the outcome with its time.
- **Actions**: **Open agent** (Focus; an archived agent opens read-only there), **Open card** (Artifacts on its board
  with `cardId`, `open: true`; disabled with "The card's board was deleted" when `artifacts.list` has no such board;
  absent without a card), **Review changes** while the agent is live with a worktree.
- **Keyboard**: the list is a `listbox` named Runs (`aria-activedescendant`): arrow keys, Home and End move, Enter
  selects; Esc anywhere in the tab clears the selection and the trace (it replaces the route).

## Before and after

Changing how agents work is half of it; the other half is knowing whether the change helped. Main records the line's
setting changes and the inspector's **Changes** tab (`Compare.tsx`, `changes.ts`) compares the runs on each side of one.

- **What is recorded** (`apps/desktop/src/main/services/line-changes.ts`, protocol `line-changes.ts`): around each save
  in the person's path (`settings.update` from any screen, and a global technique saved or deleted), main compares
  what shapes the line before and after: Max running, Spawn's default CLI, the number of techniques on by default, the
  number of your paths that need a person, Autopilot's limits and budget, the gate (checks, reviewer, reviewer CLI,
  re-runs, send back at most), keep current, and per project the builder model (`builder_models`: `project_default`, a
  built-in preset's id, or `own` for anything else, so a change from one own model to another is not recorded), the builder extensions (`builder_extensions`: `all`, or how many are allowed, never which, so swapping one for another is not recorded), the landing mode, push, landing batch, forge auto-merge,
  keep both, the gate batch and fix main (`LINE_CHANGE_SETTINGS`). Each one that changed is appended as
  `{ at, setting, from, to, projectId? }`: typed values only (numbers, booleans, enum values, counts), never a path, a
  pattern or a technique's name. The newest 200 are kept ([storage](storage.md), `ui_state` key `line-changes`). A save
  that changes nothing on the line, or only `ui.accent`, records nothing; a failure to record never fails the save.
- **The list**: `autopilot.lineChanges { projectId? }` → newest first, the global changes plus the scope's project's own
  (with All projects, every project's). Each row: "Send back at most 3 → 2 · 4 days ago" and the stage it shapes
  (`LINE_CHANGE_STAGE`), reloaded on `settings.changed`.
- **Choosing one** (route `change`, pushed so Back leaves the compare) asks `autopilot.runs` for two equal windows
  (`compareWindows`: each `min(30 days, now − at)`, so the after side is cut at now): `{ from: at − span, to: at }` and
  `{ from: at, to: at + span }`, of the scope's project or the change's own. A window counts the runs that **began** in
  it (approval, else start), so a run counts on one side only. The stages read "median 14m → 9m" (milestones
  "7 → 6 runs"), the edges "Sent back · 7 → 2" (`compareRuns`), the stage the change shapes is outlined (dashed accent,
  `data-changed`), and a banner above the line names the change, the span on each side and the run totals, with
  **Stop comparing**. The tab adds runs, merged and the median lead time before → after. The compare wins over a
  traced run and the range's numbers; edge counts are not links while comparing.
- **Too few runs**: with fewer than 5 runs on a side (`LINE_COMPARE_MIN_RUNS`) the banner says "Too few runs to
  compare: 3 before and 8 after", and the numbers are still shown as they are.

## Changing the line

The settings that shape a stage are edited where the person sees it: after seeing that the reviewer sends back half
the runs, or that starts wait on the plan's usage ceiling, they change that stage in place. These are the settings of
Settings › Agents and Techniques, not copies: the rows are Settings' own components
(`screens/Settings/autopilotRows.tsx`, also used by [Settings › Agents](screen-settings.md)), with the same labels,
ranges and validation messages, drawn compact (`CompactRows` in `Settings/ui.tsx`: the description moves behind the
title's info tip). Each saves at once through the settings store (`savePatch` → `settings.update`), and the graph is
drawn from the live store, so a change here redraws the line at once, and a change made in Settings (or another
window) shows here without a reload. `LineSettings.tsx` holds the parts:

| Part | Rows |
| --- | --- |
| Dispatch | Hold starts at plan usage (10-100 %), Starts per board per day, Hold starts when agents wait for you (the review limit), Keep running slots free for work being verified (`gateReserve`), Hold starts while main fails a check, Accounts Autopilot uses (`AutopilotPoolPicker`), Pause every board / Resume every board (`autopilot.pause`, the same switch as the status bar's) |
| Build | Agent CLI for new agents (`spawn.defaultProvider`), Techniques on by default (a switch per global technique, saved with `settings.saveTechnique` as Settings › Techniques saves `enabledByDefault`; the saved technique goes into the store at once and shows as a chip on Build), Tokens per card, Working time per card, Budget agents you start by hand too |
| Checks | Run the project's checks, Rerun a failed check once, After a fix rerun only the checks that failed |
| Review | Ask an independent reviewer, Review while the checks wait, Reviewer (which CLI), Order to try |
| Send-back edges | Send back at most (`maxRounds`, 1-5): both loops then read "at most N rounds" |
| Landing | Keep waiting branches current with main, Fix pull requests on their own (conflicts, CI): the parts that are not per project; how work lands stays per project |

The send-back edges (Checks → Build, Review → Build) are selectable like the stages: a wide invisible stroke over each
line (`role="button"`, named by its edge sentence, Enter or a click) selects it (`edge` in the route, instead of
`node`); the selected edge is drawn in the accent colour. The unrecorded gate lane of past runs is not selectable.

A value outside its range shows Settings' message ("Choose between 10 and 100") and saves nothing.

Each setting row carries a stable `data-setting="<settings path>"` (`Row`'s `setting` in `Settings/ui.tsx`; Settings
shows the same attribute): `agents.verification.maxRounds`, `spawn.defaultProvider`, and for a project's own the path
with the project (`agents.landing.mode.<project>`). `LINE_SETTING_DEFS` / `lineStageOfSetting` in
`packages/protocol/src/autopilot-line.ts` list them with the stage that holds each row (a test renders every part and
keeps them equal), so the orchestrator's drive mode can open the stage and pulse the row it changes.

### The orchestrator on the line

The [orchestrator](orchestrator.md#the-autopilot-line) opens this screen with `ui_open { target: 'autopilot', node?,
edge?, runId?, range?, tab?, projectId? }`: the same route params the screen keeps (a run opens the Runs tab on it;
`projectId` switches the window's scope first). In drive mode a `settings.update` of the line's settings goes to the
stage that holds them (the send-back edge for send back at most) and pulses the row, `autopilot.runs` shows the screen on
the range, project and Started by it reads, and `autopilot.setEnabled` and `autopilot.pause` go to Approved and Dispatch.
When the route names `checks-build` and the settings no longer draw it (checks off), the other drawn send-back edge is
selected: both edges share the one setting.

It knows the screen from its feature file, `apps/desktop/resources/orchestrator/features/autopilot-line.md` (what the
line is for, when not to use it, the commands and the settings by stage, which changes to say out loud first), and the
line itself from `project_status`'s `line` part: the last 7 days of this screen's own `autopilot.runs` in a few
numbers (runs, merged, median lead time, the stage with the most time, send-backs by step, live agents per stage); see
[orchestrator › The feature map and project status](orchestrator.md#the-feature-map-and-project-status).

### A project's settings

Part of how agents operate is set per project. With one project in the window's scope, the stages that shape it get a
**This project** part under their Settings (`ProjectSettings.tsx`), made of Settings › Projects' own blocks
(`screens/Settings/Project*.tsx`, `HumanPathsBlock.tsx`), with their labels, confirmations and reasons. Nothing new goes
to main; the blocks take an optional `onSaved`, only for telemetry.

| Stage | This project |
| --- | --- |
| Approved | The project's boards that have a queue column (`artifacts.list`, each read with `artifacts.get`), each with its Autopilot switch (`autopilot.setEnabled`: main's first-time native confirmation as from the board header; when it can't go on, the board header's reason and fix, `autopilotBlocker`; switched on while a readiness station is missing, the board opens with its [readiness panel](autopilot.md#setup-readiness)) and Open board. A project with no board shows what a board is for and **Create a board…** instead; one whose boards have no queue column says so, with Open Artifacts |
| Setup | Keep up to N ready worktrees (`ProjectReadyWorktrees`) and the setup line in the readiness panel's words (its Checks station, from `checks.forProject`), once the project declares checks; Set a setup command… or Change setup command… (Settings › Projects, `setup` anchor) |
| Build | Model Autopilot's agents start with (`ProjectAutopilotModels`, `agents.autopilot.models`): a preset or one model for Claude Code, a model for Codex and Antigravity ([the model a start uses](autopilot.md#the-model-a-start-uses)); Extensions Autopilot's agents may use (`ProjectAutopilotExtensions`, `agents.autopilot.extensions`): every one on for the project, or only the ticked ones ([the extensions a start may use](autopilot.md#the-extensions-a-start-may-use)) |
| Checks | The declared checks, names and commands, read only; Accept when they are not accepted on this computer (`checks.accept`, main confirms natively); Edit checks… (Settings › Projects, `checks` anchor); Check submitted work together (`ProjectGateBatch`) |
| Needs you | Paths that always need a person, with the project's list (`HumanPathsBlock`; a list can only add paths) |
| Landing | How work lands (`ProjectLanding`, with the forge auto-merge, And push main and the batch; Merge into main disabled without declared checks, with Settings' reason; on with checks not accepted, Settings' "Nothing lands yet" line with Review and accept), Resolve conflicts where both sides only added lines (`ProjectKeepBoth`), Fix main on its own for this project (`agents.autopilot.fixMain`) |

An untrusted project shows **Trust this project…** (Settings › Projects, `project` anchor) instead of Approved, Setup,
Build, Checks and Landing, so nothing there can be switched on; Needs you shows the project's list read only, as Settings
does. With All projects each part says "Pick a project to change this", with a picker that sets the same scope as the
header's switcher.

## On a phone

Below 700px ([phone](phone.md)) the line is one column, read by scrolling down only, and the inspector is a sheet over it.
The route and what is loaded are the same; at 700px and wider nothing changes.

- **The line** (`LineColumn.tsx`): every stage a full-width block in flow order, with the text of the drawing's block
  (`StageText`, shared, uncut), the time fill, dashed when off, and the gate as a box around Checks and Review. The heading scrolls with it.
- **The arrows**: one to the next block stands between the two with its count ("3 runs"). Every other one is a line of text on the
  stage it leaves (`edgeLine` in `runs.ts`): "Sends back to Build, 3 times · at most 3 rounds", "Hands over to Needs you, 1 time",
  "Sends back to Build, 8 times · step not recorded", "Ends in Closed · discarded or archived". It has the number *and* the settings' label, where
  the drawing has room for one. While a change is compared it reads "7 → 2 times", while a run is traced "2 times by this run".
  A tap does what a click does on the drawing: a send-back opens its details, another counted arrow the runs that took it.
- **The sheet** (`ResizableAside`'s `sheet`): a tap on a stage or a send-back opens it on Overview, whatever tab was used last; its header
  names what it shows. **Runs and changes**, under the range, opens the two lists without a stage. A stage, a tab or a
  run that comes with the route opens it too (Back from Settings, the orchestrator); a change of range, or a window made narrow, does not (`useInspectorSheet`).
- **Agents**: a stage counts its agents ("2 agents here", a dot each). Its sheet lists them under **Agents here** with title and status,
  since a finger gets no tooltip; a tap opens one in Focus.
- **Show on the line**, in a selected run and in a comparison, closes the sheet, which covers what they change. A run on the line is named above
  it, with **Show all runs**; a comparison keeps its banner. Its too-few-runs note is in the sheet as well.
- **Why it waits** stands under each board's line in full, instead of in a tooltip; so the empty state does not say it again.
- Main and the sheet's content are `phone:relative`: text for screen readers is absolute, and without a positioned box around it the whole
  app could be scrolled away.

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

The `/autopilot` pageview, `autopilot_run_opened { outcome, rounds }` from the renderer when a run is selected in
Runs (`trackAutopilotRunOpened`; rounds as a count bucket, never its title, card or id), and `autopilot_line_setting_changed { node, setting }` from the renderer once per saved
change in a Settings or This project part (`trackLineSetting`): the part (approved, dispatch, setup, build, checks, review, send_back, needs_you, landing) and the
setting's name (`LINE_SETTING_KEYS` in `autopilot-line.ts`), never its value, the project, the board or a technique
([telemetry](telemetry.md)). Resume under the heading sends it too, as `dispatch` and `pause`. The account pool is counted by `pool_saved` in main. Choosing a change on the Changes tab
sends `autopilot_line_compared` once per change: the stage it shapes and whether both sides had at least 5 runs, never
the setting, its values, the project or when it changed.

## Tests

`screens/Autopilot/graph.test.ts` (flow order, arrow keys, a forward edge's path, each loop-back's lane and label,
past runs' counts on the edges and the unrecorded lane, the bypass around an off Review, edge sentences) and
`Autopilot.test.tsx` (buttons in flow order, Review off and Overview saying so, turning the reviewer on in the store
redraws it, Open in Settings on Checks → `verify`, Runs without past runs; with a mocked `autopilot.runs`: Build reads
"3 runs · median 40m", Dispatch its 90th percentile too, Checks → Build "Sent back · 2", the outcomes, the overview's numbers and loops, 30 days asks
for `30d` and Back restores 7 days, Anyone, the empty state with the line drawn, no project and its button opening the New project dialog; whether Autopilot is on: off with the
project's boards to open, on, paused with Resume, holding with its reason, a change on `autopilot.changed`, another project's
board left out, a status that can't be read; live markers on Build
named by title and status, moving to Checks, a click opening Focus). `RunsTab.test.tsx` (order and fields, the search,
Review's count opening Runs through Review and its chip, a loop's count, a run the checks sent back twice tracing
Checks → Build ×2 with its steps in order, the reasons under a Dispatch step, Esc, arrow keys and Enter, Back and Forward, Open agent on an archived run,
Open card disabled for a deleted board and opening its card, Review changes); `graph.test.ts` also covers `runTrace`,
`edgesWithTrace`, `roundsText`, `filterRuns` and `tookText`. `components/frame/Rail.test.tsx` checks the rail item's place, `aria-current` and Back.
`screens/Autopilot/Compare.test.tsx` (Before and after): the change listed with its stage, choosing it asks for both
windows, Build reads "median 40m → 20m", Checks → Build "Sent back · 7 → 2", Checks outlined, Stop comparing brings the
range back; fewer than 5 runs on a side shows the note. `main/services/line-changes.test.ts` (`maxRounds` 3 → 2 recorded
once with both values, nothing for a save that changes nothing or for `ui.accent`, the newest 200 kept, a project's
landing with its project, counts not text) and `autopilot-runs.test.ts` (the `{ from, to }` window).
`screens/Autopilot/Inspector.test.tsx` (Changing the line): turning the reviewer on from Review saves
`{ agents: { verification: { reviewer: true } } }` and Review is no longer drawn off; a send-back edge selected by a
click (and Enter on the other), send back at most 2 saves `maxRounds: 2` and both loops read "at most 2 rounds"; a
usage ceiling of 5 % shows "Choose between 10 and 100" and saves nothing; a technique turned on by default from Build
is saved with `settings.saveTechnique` and shows as a chip on Build; Pause every board; Landing's rows and its Open in
Settings (`agent-landing`); a change in the settings store while the screen is open shows in the graph and the
inspector without a reload; each saved change sends its event; why cards waited on Dispatch: the groups by size, Not
recorded, no split on another stage.
`screens/Autopilot/ProjectSettings.test.tsx` (A project's settings): with a project in scope, Pull request on Landing
saves `{ agents: { landing: { mode: { <project id>: 'pull_request' } } } }` and the Landing chip reads Pull request;
Merge into main is disabled without declared checks, with Settings' reason; Fix main on its own saves the project's
switch; a board's Autopilot switch calls `autopilot.setEnabled { boardId, enabled: true }` and Open board opens it; with a
station missing it opens the board with its readiness panel, and declined it does not;
Checks lists the commands read only and Accept calls `checks.accept`; Setup words the lockfile install as the
readiness panel does; with All projects Landing asks to pick a project; an untrusted project's Approved, Checks and
Landing show Trust this project… and no switch, radio or select.

Each of the four screen tests has a part on a phone (the column's order and arrow texts, the sheet opening and closing, agents in the sheet,
a setting saved, a run and a comparison shown on the line). `apps/desktop/e2e/phone-autopilot.spec.ts` does [On a phone](#on-a-phone) by tapping only at
390 × 844 and 360 × 800, on the built web app, and takes the pictures. Its past runs are its own, so that every arrow has a number; it reads each
arrow's text at 1280px and finds the same numbers and notes on the phone.

The Playwright e2e `apps/desktop/e2e/autopilot-screen.spec.ts` runs one card through the line with tools/fake-claude
(the same setup as `autopilot-line.spec.ts`, shared in `e2e/autopilot-setup.ts`: the check fails once, the agent
fixes it, the person merges from Review), then opens the rail's Autopilot with the project in scope: Build reads 1 run,
Checks → Build "Sent back · 1", the outcomes 1 merged; Runs lists the card, selecting it traces Checks → Build and
lists the submit, the send-back, Verified and the merge in that order; Open card opens the board on the card. Send
back at most 2, set on the selected send-back edge, comes back from `settings.get` as `maxRounds: 2` and shows in
Settings › Agents. Both specs switch Triage before dispatch off in their setup (the fake CLI runs no triage agent).
