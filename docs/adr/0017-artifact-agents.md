# ADR 0017: Artifact agents work in an empty folder and edit one artifact over MCP

- Status: accepted
- Date: 2026-11-27
- Departs from: build brief, "Agents" (every agent works in a git worktree of a project, or in the
  project folder) and "Artifacts integration" (agents get artifacts as context chips; the user edits
  in the Viewer).

## Context
Users want to work on an artifact (a design, doc or whiteboard) with an agent from the artifact's
own open view: give directions, point at the preview and send that feedback, and watch the result
land, without leaving the Artifacts screen. An artifact is a folder of versioned files in oIDE's
store (ADR 0004, ADR 0014), not files of a repository, so a worktree is the wrong place: the agent
would be told to commit and merge, could change the repo, and costs a `git worktree add` for nothing.

## Decision
1. **An artifact agent** is an ordinary oIDE agent (the user's own unmodified `claude` CLI, not
   queued behind Max running (amended 2026-12-07, below), on the Wall, asking for permissions) with `AgentSpec.artifactId` and
   `workIn: 'artifact-folder'`. Only main makes one (`artifacts.startAgent`); `agents.spawn` refuses
   both fields. One live agent per artifact (`busy` otherwise; amended 2026-12-07, below: up to three live
   conversations at once).
2. **It works in an empty scratch folder** `<userData>/artifact-agents/<agentId>`: no repo, no
   branch, no `.oide/setup`, no git watching or diff. Archiving with "delete worktree" deletes the
   folder. The project (the artifact's own, or one the user picks for a personal artifact) still
   gives it its settings, permissions and trust rules. Bypass is allowed there when Settings allow it
   (it is not the project folder).
3. **It changes the artifact only through oIDE's MCP tools.** Its system prompt is a separate
   contract (`artifactContract`: no commits, no `submit_for_review`, no repository) naming its
   artifact id. `artifacts_write` gains `edits` (exact search and replace, like the CLI's Edit tool)
   so small changes do not resend whole files. Main lets it write only its own artifact and create
   none; it always sees its own artifact (also a repo artifact of an untrusted project, since the
   user opened it and asked). Every write is a numbered version, so the open view's live-update,
   conflict, Compare and Restore flows apply unchanged.
4. **Writes to its own artifact go without a prompt in the modes that edit without asking** (Edit
   automatically, Auto, Bypass); Manual and Plan still ask for each write.
5. **Point and comment.** Every HTML page main serves from `oide-artifact://` loads
   `/__oide/picker.js`, inert until the Artifacts screen (the frame's parent) turns pick mode on. It
   posts the picked element's selector, tag, text and box to the parent, which accepts a message only
   from that frame's window and only if it parses (`PreviewPickerMessage`). The user writes the
   comments and chooses which to send; they reach the agent as one plain text message.
6. **Model and effort switch from the next turn** (`agents.setModel`, for any agent): the CLI reads
   both only at launch, so an idle process ends and the next message resumes the session with the
   new flags; a working turn is never cut short. Refused for a custom model.

## Consequences
- Artifact agents appear on the Wall like any agent (their permission prompts and errors surface
  there too), titled "Edit <artifact>".
- The agent cannot use its own Read/Edit tools on the artifact's files; it reads and writes them over
  MCP. Large binary files go through `files` with base64 or `fromFile` (inside its own folder).
- The picker script is part of every served HTML page; the artifact CSP still blocks all network
  access, and the page can post the parent only data the user sees before anything is sent.

## Amendment (2026-12-07): artifact agents take no Max running slot
Max running protects the machine and the plan from parallel *builders* (worktrees, checks, the gate).
A chat in a scratch folder making MCP edits is not that load, yet it queued behind builders (a message
to a board's agent waited an hour for an Autopilot builder) and, mid-turn, held a slot that kept the
Autopilot governor from starting the next card.

- `Supervisor.runningCount` skips agents whose spec has `workIn: 'artifact-folder'` (protocol
  `takesRunningSlot`): they neither take nor free a slot, so a queued worktree agent never starts early
  because an artifact agent finished.
- `spawn` makes an artifact agent `starting`, not `queued`, and launches it at once; a resume (`enqueueResume`)
  and `wake()` start it or hand its idle process its messages at once too, whoever waits on the same
  account. `pump()` skips the slot check for one that still sits in the queue (restored queued, or resumed
  while its cancelled launch unwinds).
- The governor's "an agent on the account is queued" line ignores artifact agents, so they never cause a
  `no_slot` hold for Autopilot or Schedules.
- Rate limits and sign-in still apply as before: a rate-limited artifact agent stops `rate-limited` and is
  not retried, and a rate-limited agent (artifact or not) still holds the account in the governor.
- The artifact agent panel no longer disables its composer and feedback tray with "Queued…"; the status
  shows "Starting…" during the launch. Settings › Agents › Max running says artifact agents don't count.

## Amendment (2026-12-07): off the Wall, the artifact's Agent panel is their home

The first Consequence ("Artifact agents appear on the Wall like any agent") mixed a chat about a design or board
with real work in worktrees: it showed up in the Wall's counts, filters, J / K / N triage and Needs you, an idle board
chat stayed there for good, New conversation sent it to the Wall's Archived view ("Archived …", Undo "…is back on the
Wall"), and Wall tiles grew Open artifact and Commit just for it. An artifact agent (`artifactId` set,
`workIn: 'artifact-folder'`) now belongs to its artifact; that consequence is replaced by these:

- **Not on the Wall.** The Wall's tiles, its filter counts and Needs you, the Projects sidebar, J / K / N (on the
  Wall, in Focus and the Next-that-needs-you command), Focus's agent list and the Archived view
  (`agents.listArchived`) all leave artifact agents out (renderer `onWall`; the store's `listArchived` with
  `artifactAgents: false`). The Wall is work that lands in a repository. Review never shows one: it does not submit
  for review (Decision 3). Agents an artifact agent *starts* (`agents_start`, Autopilot, fixers) work in their own
  worktrees without `artifactId` and stay on the Wall.
- **The Command bar** still finds one by title and opens its artifact (with the Agent panel showing), not Focus.
- **Attention still reaches the person.** A desktop notification about one (needs permission, a question,
  finished, error) opens its artifact with the Agent panel showing: main sends `artifacts.openRequested` to the
  window used last. The rail's Artifacts item shows how many artifact agents wait for a permission or an answer, and
  a click then opens the first one's artifact. Each artifact card shows a dot while its agent works ("Agent
  working") or waits ("Agent needs you"). Away from that artifact, its needs-you toast shows with Open. The app icon
  badge counts it as before.
- **New conversation** archives the agent without "Archived" or "the Wall": "New conversation. The earlier one is in
  History", with Undo bringing it back into the panel.

## Amendment (2026-12-07): several conversations at once on one artifact

Decision 1's "one live agent per artifact" made a person choose: keep chatting with a board's agent about
small edits, or plan a goal with a planning agent (planning ended the chat, which went to History), and two
plans could never run side by side. Ending a conversation, or waiting for its turn to end, got in the way.
Artifact conversations take no Max running slot (the first amendment), so a cap per artifact keeps them in
check instead.

- **Up to `MAX_LIVE_ARTIFACT_CONVERSATIONS` (3, protocol) live conversations per artifact.** `artifacts.startAgent`
  and `artifacts.planBoard` start a new one alongside the live ones and refuse with `busy` only at the cap,
  with a message naming it, one conversation to end (the oldest not on a turn, else the oldest) and how (its
  tab's menu in the Agent panel › End conversation). `agents.unarchive` applies the same cap to an artifact
  conversation (Continue, Undo). `planBoard` no longer ends a live conversation, and its `stop` input
  (Stop and plan) is gone. `liveArtifactAgent` becomes `liveArtifactAgents` (all live ones, newest first).
- **The write guard keeps them from overwriting each other.** Each conversation's whole `artifacts_write`
  carries the version it last read as `baseVersion` (the MCP server's per-agent `seen` map), so one never
  replaces a version another wrote since: it is told to read again. Edits (`edits`) apply to the latest
  version by their own text; board changes go through `board_update` operations under the artifact's lock.
  `commit` already waits until no live conversation of the artifact is on a turn.
- **The person ends conversations.** Nothing ends one on its own any more: the Agent panel's switcher lists
  the live ones (an ARIA tablist with title, status and a needs-you mark on one that waits while not
  selected; Ctrl/Cmd+Alt+← / → switch), New conversation starts another alongside, and End conversation
  (the selected tab's menu) archives one to History with Undo. The selection is kept per artifact and falls
  back to the newest; a notification about one opens the artifact with it selected.
- **Telemetry**: `board_plan_started` replaces `replaced` with `alongside` (how many were live), and
  `artifact_agent_started` gains `alongside`.
