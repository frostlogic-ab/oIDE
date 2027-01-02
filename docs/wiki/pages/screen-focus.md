# Focus screen

One agent in depth. Design: [raw/design/Focus.dc.html](../raw/design/Focus.dc.html); brief: "Screen by
screen" and "Subagents" in the [build brief](../raw/build-brief.md). Data: [agent-supervisor](agent-supervisor.md),
[subagents](subagents.md), [cli-integration](cli-integration.md). Frame and stores: [desktop-shell](desktop-shell.md).
Tokens and kit: [design-system](design-system.md).

Route: `focus { agentId, subagentId?, commandId? }` (`commandId`: a [background command](#background-commands) open in the main pane). Code: `apps/desktop/src/renderer/src/screens/Focus/`.

```
[Agents 216px] [header · transcript · what it asks · composer] [Inspector 320px basis, max 340]
```

In a narrow or zoomed window the two side panels [open over the session](#narrow-and-zoomed-windows) instead.

## Files

| File | What it does |
| --- | --- |
| `index.tsx` | Screen: route → agent, keymap scope `focus` (J / K / N, Esc → the Agents screen, Shift+Tab mode when nothing is focused), the agent list, `useStops` (subagent and command stops), `FocusBody` (keyed by agent id): rows, row context, compact dialog, polite `aria-live` for new assistant text |
| `model/transcript.ts` | Pure event → row mapping (`buildRows`), `eventsFor` / `groupByParent` (subagent filtering by `parentToolUseId`), tool labels/meta, `lineDiff` / `toolDiff`, `subagentSteps`, `subagentFiles`, `reportedSlashCommands` |
| `model/focus.ts` | `modeChoices` (the header mode menu: every mode in cycle order, Bypass disabled with its reason unless Settings allow it; project-folder agents too, ADR 0043), `nextMode` (Shift+Tab cycle over the enabled ones), `composeMessage` (composer → `UserMessage`), permission copy, subagent status text, token share, timeline geometry, routing line |
| `model/history.ts` | `useFocusHistory`: the transcript's own log for the agent on screen = `agents.events` pages (500, older pages on scroll-up via `beforeSeq`) merged with the store's live tail. Separate from the store because the store's tail is capped at 2000 and would drop scrolled-back history. `useHeldHistory` is what the screens read: nothing until the events are the open agent's, or the first message of the agent before it stays on screen |
| `model/ui.ts` | Expanded/collapsed state (subagent cards, tool output, thinking, long diffs) outside the rows, so it survives virtualization |
| `components/Transcript.tsx` | `@tanstack/react-virtual` list with measured rows; sticks to the bottom until the user scrolls up ("Jump to latest"); top reach loads the previous page and keeps position |
| `components/rows.tsx` | Row components memoized on `key` + `v` (seq of the newest event that changed the row) + the stable shared context; `subEvents` and `now` (change every batch) come from `RowLiveContext`, read only by subagent cards. `toolDiff` is cached per input object |
| `components/TakePlayer.tsx` | A video export agent's take (ADR 0052) under its `video_export_finish` call, labelled "Deliver take N" (`videoTakeOf` in `model/transcript.ts`: a finished, non-error result `{ "ok": true, "take": n }`; a failed attempt gets no player): `<video controls preload="metadata">` on `oide-video://<agentId>/take-<n>.mp4` (`takeVideoUrl`), sized to the take's aspect (at most 360 px high), the take line (number, time, note), **Open large** (`TakeDialog`, also opened by Play in `VideoTakes.tsx`) and **Show in folder**. A file that cannot load, or no scheme (web mode), reads "This take is no longer in *folder*."; starting a take pauses the one playing. The player loads with `crossOrigin="anonymous"` (once more without it if that load fails) and, for a live agent, has **Comment here**: see [Comment on a take](#comment-on-a-take). A take with scenes gets the scene strip and a **Scenes** toggle: see [Step through a take's scenes](#step-through-a-takes-scenes). See [video export](video-export.md#playing-a-take-in-the-app-oide-video) |
| `components/TakeComments.tsx`, `videoComments.ts`, `videoFrame.ts`, `model/videoComments.ts` | [Comments on a take](#comment-on-a-take) at its moments: the editor, timeline markers, list and Send to agent; the per-agent drafts (zustand); `grabFrame` (the frame on screen as a JPEG); `videoCommentsMessage` (the one message), `sceneIndexAt` / `sceneStep` / `sceneRange` |
| `components/TakeScenes.tsx` | [Step through a take's scenes](#step-through-a-takes-scenes): `SceneStrip` (chips, Previous / Next scene), `ScenesView` (a row per scene with its frame, copy, narration, screen and comment box), `useSceneFrames` (each scene's middle frame from a hidden second `<video>`) |
| `components/Streaming.tsx` | "Writing…" from `partial` deltas: listens to `agents.batch` itself (partials are not stored), flushes once per frame, re-renders only itself |
| `components/Markdown.tsx` | `marked` → DOMPurify (no style/iframe/img/forms) → cached HTML; links open via `shell.openLink` (http/https; main confirms a site off the allow-list first, see [security](security.md#window-hardening)); a refused link shows a toast |
| `components/AgentList.tsx` | [The agent list](#the-agent-list): the agents on the line as one-line rows (shared `components/LineRow.tsx` and `StatusMark.tsx`), grouped by what needs you and by step; the open agent shows its lead + subagent tree, then its [background commands](#background-commands) |
| `components/SidePanels.tsx` | The agent list and the Inspector in [narrow and zoomed windows](#narrow-and-zoomed-windows): `useSidePanels` (which one is open, Esc, where the focus goes) and the buttons in the session headers |
| `components/BackgroundCommand.tsx` | One background command's view (`BackgroundCommandView`: command, folder, started at, timeout countdown, status, exit code, output tail, Stop) and the shared `StopCommandDialog` |
| `lib/background.ts` (renderer, shared with the Wall) | Background command helpers: label, status colour and text, elapsed / timeout left, running vs finished split, tool use id → command id |
| `components/StepTracker.tsx` | The line's five steps under the title, see [Step, status and the next that needs you](#step-status-and-the-next-that-needs-you) |
| `components/SessionHeader.tsx` | Lead header ([status, step and Next that needs you](#step-status-and-the-next-that-needs-you); project, worktree, "started by <agent>" for an agent another agent started (`AgentSummary.startedBy`, ADR 0027; hidden below 700px), mode menu (any mode at any time, e.g. Plan → Manual → Auto or Bypass; portalled `Menu` so the clipping meta line does not cut it; a streaming transcript does not close it; Bypass offered to project-folder agents too (ADR 0043); Allow Bypass and Auto follow the agent's own CLI, ADR 0030), model (for Antigravity agents "Antigravity ·" and a menu of agy's models, switched live with `agents.setModel`), when it was created, context ring → compact, Raw terminal, Pause/Resume, Run again (error / stopped), Archive, More actions, Stop; the title is renamable: pencil or double-click, see [Header extras](#header-extras)) and subagent header (breadcrumb, model/effort/route/status/tokens, own context ring, Stop subagent) |
| `components/PhoneActions.tsx` | The header's actions [on a phone](#reading-and-steering-on-a-phone): one button for the state and More with the rest; also the More menu and its copy items, which the desktop header uses |
| `components/AskCard.tsx` | [The ask card](#the-ask-card) above the message field: what the agent waits for, with the answer on it. `askFrame.ts` holds its frame, shared with the two forms below |
| `components/VaultCard.tsx` (shared with the artifact Agent panel), `VaultRequestDialogs.tsx` | [The Vault request](#the-vault-request) in the ask card's place, and its two dialogs: Confirm that it is you, Always allow. The words come from `model/vaultRequest.ts`, the requests from `stores/vaultRequests.ts` |
| `components/PermissionPrompt.tsx` (shared with the artifact Agent panel and the orchestrator) | The permission form: what it asks in full (a command keeps its line breaks and scrolls, never cut; one for a server, `vault_ssh`, has `user@host:port` above it; an MCP tool without words of its own shows its whole input as JSON, `lib/wholeInput.ts`, and its summary only when the input is empty), the answers underneath; Y / Always in &lt;project&gt; / D answer the exact `requestId` once (`answerPermission`); an `agents_start` prompt (ADR 0027) reads "wants to start a new agent" with labelled rows (title, mode, starts from, model, card; `startAgentPrompt` in `model/focus.ts`, the title one clean line) and the whole goal in a scrollable box (never cut), never with Always. A plan (`ExitPlanMode`) is a plan approval, not a tool to allow: "Has a plan ready: approve it to start implementing", the whole plan as markdown in a scrollable box, then **Start, edit automatically** (Y; `implementIn: 'acceptEdits'`), **Start, ask before edits** (`implementIn: 'default'`) and **Keep planning** (D; denies with `KEEP_PLANNING_MESSAGE`, the agent stays in plan mode and waits for feedback in the composer). Answers are built by `permissionAnswer` in `model/focus.ts` (shared with the Wall). An `AskUserQuestion` gets `QuestionPrompt.tsx` instead: each question with its header, options (radio, or checkboxes for a multi-select) and an "Other" text field; Send answer(s) (enabled once every question has one) returns them as `updatedInput.answers` (`model/questions.ts`), Skip denies with `SKIPPED_QUESTIONS` (a note to carry on); no Allow/Always and no Y / D keys |
| `components/Composer.tsx` | Enter or Ctrl/Cmd+Enter sends (the Send button's title names the platform's keys, `modEnterLabel()` in `lib/bridge.ts`), Shift+Enter newline, Shift+Tab switches mode (as in the CLI); `/` menu (shared `components/SlashMenu.tsx`); pasted screenshots, dropped files and Attach file (paperclip) as removable chips (shared `components/Attachments.tsx`); Attach artifact picker (shared `components/ArtifactPicker.tsx`, `artifacts.list`): ticks several at once, each a removable chip (the chips wrap and scroll past two lines), all sent as one `artifact` message with `artifactIds` in the order picked, up to `MESSAGE_ARTIFACT_LIMIT`; the agent's own artifact is never offered. When it cannot take messages it is disabled and says why (`disabledReason`; under a draft too, which hides the placeholder): "It can take messages once it starts" (queued) or "Merged. This session is read-only."; an agent archived another way has only its read-only line. Unsent text is a per-agent draft (`composerDrafts.ts`, module-level, in memory only): switching agents or leaving Focus keeps it and coming back restores it; a successful `agents.send` removes the sent text and keeps only what was typed after it while the send was in flight (`afterSent`, so Enter can't send it twice; a composer mounted again for that agent meanwhile is told through `onDraftChange`), a failed one keeps it, and removing or archiving the agent drops it. The picked artifacts and attachments are still cleared on agent change and after a send |
| `components/AutoBlockedBanner.tsx` (shared with the artifact Agent panel) | While `summary.autoBlocked` is set ([agent-supervisor › What Auto mode blocked](agent-supervisor.md)) and no permission prompt is pending: a warn-bordered note above the composer, "Auto mode blocked &lt;summary&gt;." (the permission prompt's text for the call, else the tool; "It blocked N more actions before that." when `count` > 1). **Retry and ask me**: `agents.setMode` `default` (Manual, never Bypass, so Autopilot, planners and other no-Bypass agents keep their rule) then one `agents.send` text message asking the agent to retry that exact action (`autoBlockRetryMessage`); in Manual the CLI sends it to `mcp__oide__permission_prompt`, so the usual `PermissionPrompt` asks; the header's mode menu shows Manual and the person can set Auto back. **Dismiss**: hides it for that block (`agentId:toolUseId:at`, in memory, shared by Focus and the panel); the reducer clears `autoBlocked` on the person's next message or a mode change, and a new block shows it again. Never on an archived agent. Telemetry `auto_block_answered { action, surface }` |
| `components/SuggestedActions.tsx` | Next steps for an agent with no branch to land, inside the ask card's place: a video export's takes; an artifact agent's finished turn → Open artifact and Commit (only with uncommitted files). Hidden while a permission prompt is pending, in a subagent view and for archived agents |
| `components/WorktreeRecreatedNote.tsx` (shared) | Above the composer while `summary.worktreeRecreated` is set: "Worktree recreated from oide/&lt;slug&gt;; setup runs before the next turn" (Unarchive made the cleaned-up worktree again from its kept branch; the line goes once the setup ran, see [agent-supervisor](agent-supervisor.md)). An archived agent's read-only line (`archivedResumeNote`) promises a new worktree ("Unarchive makes it again from oide/&lt;slug&gt; when that branch is still there and its old folder is free") only when Unarchive may make one: worktree deleted, a session or an agent that never started (`started: false`), a branch, its own old folder (not one the pool handed on) and a trusted project; otherwise "Its worktree was deleted, so it cannot be resumed." |
| `components/QueuedGoal.tsx` | While the agent waits in the queue and never launched (`goalEditable`: queued or paused while queued, no worktree, not a reviewer): a "Waiting for a free slot" (or "Paused before it started") card above the composer with the goal it will start with (`agents.goal`), the model and effort it starts on (shared `components/ModelPickers.tsx`, `agents.setModel`) and Edit goal: a textarea, Ctrl/Cmd+Enter or Save goal saves through `agents.setGoal`, Esc or Cancel closes without a call. An open editor is kept per agent in memory, so switching agents or leaving Focus does not lose it. A `conflict` (it started meanwhile) closes the editor with the error toast; if it starts while an edit is unsaved (card on screen or not), the edit is dropped and a toast says to send the change as a message |
| `components/CompactDialog.tsx` | "Compact this session?" → `agents.compact`; modal keymap scope |
| `components/Inspector.tsx` | Tabs [Details](#the-details-tab) (the overview: plan, changes, where the work came from, artifacts in use), Subagents (counts, routing, timeline, cards with Open/Stop, token share, then a Background commands section with Open/Stop; the tab label counts subagents and background commands), Changes (`git.diff` → Review; clicking a changed file opens Review on that file), Artifacts (`artifacts.list` + `artifacts.uses` filtered to this agent, plus its `mcp__oide__artifacts_*` calls), Terminal; Agent tools footer (the extensions on for the project, `useProjectExtensions`) |
| `components/terminal/TerminalTabs.tsx` (shared with Files) | Terminal tab: several shells in the agent's worktree (group `agent:<id>` in `stores/terminals.ts`), a tab per shell with close ×, New terminal; the first shell opens by itself. xterm (`TerminalView.tsx`) is lazy-loaded with the first one shown. Shells keep running when you switch agents or screens and close when the agent is archived or removed. See [Files › Run scripts and terminals](screen-files.md#run-scripts-and-terminals) |
| `components/frame/PlanUsage.tsx` (frame) | Status-bar plan meter, see [desktop-shell](desktop-shell.md) |

## Transcript mapping

| Event | Row |
| --- | --- |
| `user-text` | Right bubble; the CLI's own `[Image: original WxH, displayed at …]` note after an image Read is never a bubble (the parser drops it; one stored before that, right after a tool result, is hidden; see below); `[Request interrupted…]` and `<local-command-stdout>` become notices; `<command-name>` lines hidden; `origin: 'oide'` is the "Sent by oIDE" message, except with `notice` (an `oide-notice`, the [overlap heads-up](agent-supervisor.md#overlap-notices)): then one small oIDE line (branch icon, e.g. `oIDE told the agent that "Agent B" also changes src/x.ts`) with **Show message** revealing the text the agent read; a peer's note (`message_agent`, [agent-supervisor](agent-supervisor.md#peer-notes-message_agent)) is the same small line in both transcripts: `Message from "Agent A": …` on the agent that got it, `Note sent to "Agent B": …` (with "(held until its next message)" when B was idle) on the sender, the note itself behind **Show message**; find searches the line, Markdown export writes it under **oIDE:** (`OideNotice.test.tsx`) |
| `assistant-text` | Markdown |
| `thinking` | Collapsed "Thinking" (adjacent blocks merged); empty text (Haiku) shows "Thinking…" |
| `tool-use` / `tool-result` | Consecutive calls share one card; results attach by id; adjacent Reads merge into "Read N files"; Edit/MultiEdit/Write show an inline diff (12 lines, Write 6, then "Show all"); a line expands to what the call asked for, then its output: a **Command** block (Bash, PowerShell, Codex commands translated to `Bash`, agy `run_command`: the whole command, unclipped, in JetBrains Mono, with its description, `cwd` / `Cwd`, "timeout 2m" and "in the background"; Copy = `Copy command`, the exact text) or an **Input** block (Grep / Glob pattern with path, glob / type and flags; WebFetch URL and prompt; WebSearch query; an MCP tool's arguments as pretty JSON, cut at 4,000 characters with "… N more characters"), from `toolInputDetail` in `model/transcript.ts`. Read / Edit / Write, captures and takes have none (already shown in full). A command line's right-hand meta (`toolMeta`): while it runs, `running 1m 12s` from the call's event time, plus `· times out in 3m 48s` when the input set a `timeout` (ms; `· past its timeout` after it), ticking once a second in its own `RunningMeta` span (its own clock, mounted only on running command lines, so finished lines never re-render on the tick); once finished, `exit N` when the result says so (Claude Code's error result first line `Exit code N`, the `(exit N)` line `codex/translate.ts` appends to a failed Codex command, agy's `Command exited with code N.`), red unless 0; a command launched in the background (`run_in_background: true`, or moved there past its timeout) reads `in the background` once its launch result arrives; otherwise its first output line. A call Auto mode's classifier blocked (an `auto-denied` event after its result, or the call `summary.autoBlocked.last` names, `RowContext.autoBlockedToolUseId`) reads **Blocked by Auto mode** in amber (amber dot) instead of the error's first line; expanded, a line gives the classifier's reason (`Reason: [Undermining Oversight]` in its text, `autoBlockReason`) and how to let it through, then the classifier's full message. A line with an input block expands even while it runs or has no output; the clipped label (120 characters) carries the whole label as its tooltip, and so do subagent step rows and the collapsed latest step; a finished Read / read_file of a PNG, JPEG, GIF or WebP file shows that image under the line (see [Images an agent reads](#images-an-agent-reads)) |
| `tool-use` `vault_ask`, `vault_run`, `vault_fetch`, `vault_ssh` (both spellings of the name: `mcp__oide__…`, agy's `mcp_oide_…`) | One line, "Vault *entry*", with what came of it: waiting for you, allowed once, allowed for this session, always allowed, denied, no answer yet, the vault is locked, removed from the vault; for a command `allowed, exit 0`, on a server also `allowed, not logged in`, for a web request `allowed, answer 200`, or why it stopped (`model/vaultCall.ts`; its test reads the texts the tools really write). In a subagent's steps too |
| `tool-use` Agent/Task | Subagent card (name, model · effort chip, route, status/time, Open; collapsed latest step or expanded steps + tokens/files); its `tool-result` is the report, absorbed into the card |
| `result` | "Turn finished · N turns · 2m 13s"; errors and `/compact` results as notices |
| `error`, `rate-limit`, `review-submitted` | Callouts / review card (Review changes) |
| `compact`, `mode-changed`, non-zero `exit` | Notices |
| `auto-denied` | No row: marks its call's line "Blocked by Auto mode" (above) |
| `init`, `usage`, `status`, `todos`, `subagent*`, `permission-*`, `plan-usage`, `stderr`, `unknown` | Hidden (they feed the header, inspector and prompt) |

### Right-click a row

Tool lines and messages have a right-click menu (`useContextMenu`, [design-system › Right-click
menus](design-system.md#right-click-menus); `context_menu_opened` with surface `focus_tool_line` or
`focus_message`). The row shows `bg-selected` while it is open. By touch a `···` under a message opens the same menu.

- **Tool line** (the line's button; the Menu key or Shift+F10 opens it from the keyboard). Items come from the
  call's input through `toolCallTarget` in `model/focus.ts`, which reads it with `permissionCopy`, so one parser
  covers Claude Code, agy and Codex tool names (Codex arrives as `Bash` / `Edit` / `Write`):
  **Copy command** (Bash, PowerShell, `run_command`: exactly the command); **Copy path** and **Open in Files**
  (Read, Edit, MultiEdit, NotebookEdit, Write and agy's `read_file` / `edit_file` / `write_file`): Files opens on
  the agent's worktree with the path made relative to it (`worktreeRelativePath`; `\` becomes `/`, Windows paths
  compare without case); a file outside the worktree leaves Open in Files disabled; **Copy output** (the result
  text, when there is one); **Expand** / **Collapse** (when the line expands). Merged Reads offer only what applies
  to the whole line.
- **Message** (your message, the agent's text, a subagent's report): **Copy text** (your message as typed; the
  agent's text as rendered) and **Copy as Markdown** (`rowToMarkdown` from `model/exportMarkdown.ts`, the same
  block Copy transcript as Markdown writes; the agent's text is already Markdown). On your own message, **Put in
  composer** fills the Composer draft through `composerDrafts.ts` (`setDraft(…, notify)`, so an open Composer
  shows it; added after a draft already typed, never over it) and never sends. oIDE's own messages have no menu.
- **Selected text and links win.** A right-click over text selected in the row, or on a link, does not open the
  row menu and does not call `preventDefault`, so the native edit menu (Copy, Open link:
  `main/edit-context-menu.ts`) opens instead.

### Images an agent reads

Added 2026-12-13. When an agent Reads an image (a video export reading `assets/screens/*.png` and its own
`npx remotion still` frames, or any agent reading a screenshot), Focus shows the picture under the Read line, as it
shows a `capture_page` screenshot: `readImagePath(call)` in `model/transcript.ts` picks a finished, successful
`Read` / `read_file` whose path ends in `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`; `ReadImages` in
`components/CaptureShot.tsx` loads it with `agents.readImage { agentId, toolUseId }` (one image large, a merged
"Read N files" line as a strip of 96×64 thumbnails), with "Loading image…" and the error as the missing state; a
click opens `ImagePreviewDialog`. `CaptureShot.tsx` is the shared loader (`ToolImage`, taking a fetcher) for both.
Main reads the file only from inside the agent's working folder ([security](security.md#images-an-agent-read)).

The CLI (2.1.333, recorded in `tools/fake-claude/fixtures/real-read-image.jsonl`) follows such a Read with its own
`user` message flagged `isSynthetic`: `[Image: original 2600x1839, displayed at 2296x1624. Multiply coordinates by
1.13 to map to original image.]`. The parser (`packages/agent-core/src/parser.ts`, `CLI_IMAGE_NOTE` in
`@oide/protocol`) drops it, and the same note next to a `tool_result` (older CLIs); text the person typed is never
touched. Transcripts stored before the fix still hold it as a `user-text` right after a `tool-result`; `buildRows`
hides it there.

Subagent view = events whose `parentToolUseId` is the subagent's Task id, between an intro (info banner,
"Task from the lead agent") and the closing note or its report. Messages typed there go to the lead,
prefixed `About the subagent "<name>":`.

## The agent list

The line at hand (design: the Focus list of the oIDE Design), 216px wide and resizable. About thirty agents fit where six
cards did.

- **Groups**, top to bottom: Needs you, Finished, Working, Checking, Queued, each with its count ("Needs you · 3").
  Empty groups are not shown; landed work and reviewers are not listed. `lineGroups` in `lib/line.ts` decides both
  ([screen-wall › The line](screen-wall.md#the-line)). An agent that needs you (`isNeedsYou`: the same agents N goes to)
  is only under Needs you, whatever its step, also when its turn is over and it waits for the [Vault](vault.md#telling-the-person). Any other turn that ended, a pause and a stop do not count as needing you anywhere in
  oIDE, so they lead Working.
- **Rows** are the line's (`LineRow`): 26px, mark and title; the status and what it does now are in the tooltip and the
  status in the accessible name. By touch and in a window under 480px the row says them itself and has a "…" for its menu
  ([the Line on a phone](screen-wall.md#the-line-on-a-phone)). The open agent has `aria-current`. Another agent with subagents at work (running or
  waiting for a permission) shows how many. Click or Enter opens an agent; on the open one it goes back to its lead.
- **The open agent's tree** hangs under its row: lead, subagents, [background commands](#background-commands). An open agent
  outside the project scope is listed in its group; one that is not on the line (a reviewer, an archived session, an
  artifact's agent) is a row above the groups.
- **Menus** (right-click, the Menu key or Shift+F10). An agent's row: the agent's menu (`agentMenuItems`, surface
  `focus_agent_list`; the Wall tile's, see [screen-wall](screen-wall.md)), so another agent can be stopped or archived
  without leaving this one; Compact goes straight out here (no dialog). A subagent's row: `subagentMenuItems`, shared with
  the Wall's chips: Open subagent; Stop subagent while it is active (the header's `stopSub`, so the header's button turns
  into "Stopping at next tool call…" too, and the item shows that, disabled, once sent); Copy name (surface `subagent`). A
  command's row: `commandMenuItems`: Open command; Stop command… while it runs (asks first); Copy command (surface
  `background_command`).
- **Keys**: J and K walk the groups from top to bottom and wrap; N takes the next under Needs you, [the same kind of need
  first](#step-status-and-the-next-that-needs-you). The open row scrolls into
  view, and the keyboard focus goes along when it was on a row.
- **An agent that changes group keeps its row**: the list is one flat `<ul>` with the headings in it, keyed by agent, so
  React moves the row with its focus, open menu and tree. The list is outside `FocusBody`, so it keeps its scroll position
  from agent to agent.
- **Back** (the button, or Esc) returns to the view of the Agents screen the person left (`useWall.view` stays as it was).
  The button reads "The line" when that is the Line, else "Back to wall".

## Background commands

Commands the agent left running (`AgentSummary.backgroundCommands`, ADR 0054: Claude Code's Bash
`run_in_background` or one moved there past its timeout, Codex background terminals, agy `run_command` past
`WaitMsBeforeAsync`) show like subagents:

- **Sidebar** (`AgentList` `SubTree`): after the lead and its subagents, one row per running command: terminal
  icon, status dot, its description or the start of its command, elapsed time (only running rows tick, each on
  its own once-a-second clock). Finished ones (done, failed, timed out, stopped) fade and fold into a
  "Finished" disclosure, which stays open while one of them is on screen. Rows are buttons with
  `aria-current` and a right-click menu (Open, Stop while running, Copy).
- **Command view** (route `commandId`; an id the agent does not have falls back to the lead view): breadcrumb
  back to the lead, the label as the heading, status text and timeout countdown; the full command, the agent's
  working folder (the summary has no per-command cwd), started at, running for, timeout, status, exit code once
  finished, and the output tail (last ~4 KB oIDE has seen: the agent's reads of its output or the final result)
  in a scrolling mono block that stays pinned to the bottom while you read the bottom. Stop (running only;
  `aria-label` "Stop background command <label>") asks "Stop this command? The agent keeps running." and then
  calls `agents.stopBackgroundCommand { agentId, commandId }`. A `failed` outcome or an IPC error shows inline
  (`role="alert"`) and as a toast; `already_ended` and `stopped` toast. The transcript is not mounted there; the
  composer still talks to the lead.
- **Inspector › Subagents**: a "Background commands" section with the same entries (running first), each with
  Open and, while running, Stop (same confirm). Shown even when the agent has no subagents.
- **Transcript**: the Bash line that launched one (`toolUseId`) gets a "Running in the background · Open" line
  under it (`RowContext.commandByToolUse` / `onOpenCommand`, keyed only on the launch ids so a new output tail
  does not re-render rows).
- The Wall tile keeps its background count; nothing else on the Wall changes.

## Step, status and the next that needs you

Added 2026-12-27 (design: the Focus header of the oIDE Design). The header has three rows: title, status and **Next that
needs you**; what the agent is and its actions; its step on the line. They wrap only where the session is [the only column](#narrow-and-zoomed-windows).

- **Step** (`StepTracker`): Queued, Working, Checking, Finished, Landed, an ordered list from `lineMarkOf`
  ([screen-wall › The line](screen-wall.md#the-line)). A done step is green with a check and reads "(done)"; the current one
  is bold in its status colour with `aria-current="step"`; a later one is grey and reads "(not reached yet)". Work that was
  sent back is in Working again, so Checking is not done. Not shown for an agent that is not on the line (a reviewer, an
  artifact's agent, an archived one that did not merge) or for a video export, which has nothing to merge.
- **Status** next to the title: the text of `lineMarkOf`, the same as the row's in the list, and how long it has lasted only
  where the summary records it (`statusTime` in `lib/lineStatus.ts`, shared with the row's tooltip). An archived agent has
  its badge there; an agent that is not on the line keeps its status in the second row.
- **Next that needs you · 4** (with the key from the keymap) counts the *other* agents under Needs you; hidden when there
  are none. The button and N go to the next one with the same kind of need (its mark: permission, question, stopped, …),
  else to the next with any need, in the order of the list and wrapping (`nextNeedOfKind` in `stores/agents.ts`). Focus
  remembers what the open agent needed, so after answering a question N goes on to the next question. While two agents of
  a kind stay unanswered, N goes back and forth between them; J and the list reach the others. The button keeps the
  keyboard focus from agent to agent. The app-wide command (`oide.nextNeedsYou`) still goes by order alone. Telemetry:
  `focus_next_needs_you { via, same_kind }`.
- **Narrow** (session width under 700px): only the current step keeps its text, the button reads
  "Next · 4" (its accessible name stays whole) and the actions are icons. The mode and model menus are outside the meta
  text that gets cut, so they stay in reach.

## Narrow and zoomed windows

Added 2026-12-27 (design: the 1100px and 760px layouts of the oIDE Design). The window is never narrower than 1100px, but
at 200% zoom it has room for 550px. The layouts are container queries on the screen (`@container/focus` in `index.tsx`), at
the design's widths less the 56px rail, so a pinned orchestrator panel counts as well.

| Window | Class | Layout |
| --- | --- | --- |
| up to 1100px | `@max-[1045px]/focus` | The Inspector is hidden. A button at the end of the header opens it over the right of the session, with its title and × in one 44px row above the tabs |
| up to 760px | `focus-narrow:` (its box under 705px, or a [phone](phone.md#a-turned-phone)) | One column. **Agents**, the back button at the start of the header, opens the agent list over the whole session; its first row goes on to the Agents screen. The header's buttons have a row of their own and the title the full width under them (two lines at most). When the window is too low for all of it, the session scrolls and the transcript keeps 120px |

- **One panel at a time** (`useSidePanels`, given to the headers through a context). Opening moves the keyboard to the
  open agent's row or the selected tab. Esc, the panel's × and a pick in it (an agent, a subagent, a command) close it and
  return the focus to its button; the next Esc leaves Focus. A click or focus in the session closes it too, and the focus
  stays there. J and K walk the open list; the Inspector closes when another agent opens.
- **Y and D answer nothing while a panel is open over the session** (`covers()`, read by `PermissionPrompt`): what is
  allowed is what was shown. They work again once it is closed.
- **Raw terminal** and **Comment on plan** open the Inspector on their tab where it is hidden. The shell does not take the
  keyboard there (`TerminalTabs autoFocus`), so Esc closes the panel. Once in the shell, Esc and Tab are the shell's;
  **F6** goes back to the tabs, and the panel says so.
- Every session header has both buttons: lead, archived, subagent and background command. On a phone the lead's Inspector
  button is an item of More, which stands for it (`buttons.inspector`): the focus goes back to More.
- Only CSS knows the layout. A panel can open when its button is visible (`checkVisibility`), so in a wide window nothing
  opens and Esc goes straight back.
- `reading-flow: flex-visual` keeps Tab in the order on screen where CSS `order` moves things.

## The ask card

`components/AskCard.tsx`, directly above the message field, shows one ask at a time, in this order; nothing while the agent
works on its own. In a subagent's view only the first kind shows. The notes (Auto mode blocked, budget, card changed,
stopped for its card, worktree recreated, queued goal) stay above it.

1. **Permission, plan or question** (`PermissionPrompt.tsx`, `QuestionPrompt.tsx`). When other agents ask exactly the same,
   **Allow for all 5 that ask this** ("for both") answers each with its own request id. The group is `askingTheSame` in
   `Wall/line/asks.ts`: the rules of the [answer cards](screen-wall.md#what-clears-the-most), so never a plan, a question or
   starting an agent, and only agents in the project scope. An MCP tool shows its whole input, however many ask; another tool
   that is not a command, file or page only when several do. Y and D answer the open agent only.
2. **A Vault request** ([below](#the-vault-request)). It can stay after the turn ended; then the card of 3 or 4 is under it.
3. **Stopped with an error**: `summary.error` (else the exit code), "Its work is kept. Resume starts the session again where
   it left off." and Resume. When `resumeBlocked` is set: why, and no claim that the work is kept. Over its budget as well:
   the budget note's Continue is the only way to resume.
4. **Finished work.** *Ready to merge* with **Merge** when `canMergeFromLine` allows it: the same confirm dialog and
   `mergeFromLine` as [the line](screen-wall.md#what-clears-the-most), which checks everything again. Otherwise Review diff,
   Open PR and Push as on the Wall tile, under what the work waits for ("Ready for review", "CI fails", "Conflicts with main", "Needs a person", "In review",
   "Gate failed", …), with how the project lands it (Review's `LandingNote`).
   The card says only what is known: "Checks passed", "Review passed" or "Checks and review passed" from the gate's own steps
   once it is done, "No checks ran" when they were skipped, and "No conflicts with main" only from a `git.predictMerge`
   answer given since the card appeared and since the last `git.changed`, on a branch that has commits.

**Focus after an answer.** The answered card goes away with its button, so the keyboard focus moves to the message field (to
its box when it is disabled), unless the person already moved on. Y and D pressed outside the card leave the focus where it
is: N and J then still go on to the next agent instead of typing into the field. Telemetry: `focus_ask_answered { ask, agents }`.

## The Vault request

An agent that calls `vault_ask`, `vault_run`, `vault_fetch` or `vault_ssh` waits for the person in every permission mode ([vault › Asking](vault.md)).
`components/VaultCard.tsx` shows it, from `AgentSummary.vaultWait` and the open requests. This is where the person decides, and the only place besides the
artifact Agent panel: the [Wall](screen-wall.md#tile) and Allow all never answer one.

- **What it shows**: the entry; the agent and who started it; the project; the command, the request (`POST https://…`) or the host; for a command oIDE runs,
  how it gets the secret; the reason, marked "in the agent's own words"; what oIDE does with the secret. For an SSH key also the server's keys
  (`hostKeys`) and whether they came from `known_hosts` or from the server itself, since a yes is for these only.
- **All of it.** A long command or reason scrolls in the card and **Show all** opens it whole. `lib/visibleText.tsx` writes control, direction and
  invisible characters out as `[U+202E]`, and isolates the direction of each text.
- **Answers**: Allow once (Y), This session, Always…, Deny (D). A use outside the entry's addresses or commands says so and has only Allow once and Deny. On a phone Deny
  sits beside Allow once, and the two that last longer are under them.
- **Nothing counts in the first 700 ms** (`VAULT_SETTLE_MS`), and a key pressed meanwhile starts them again, so that typing allows nothing. The next request, or the
  same one with another meaning (outside the entry now, other server keys), starts afresh. Y and D do nothing while a side panel covers the card.
- **Always…** asks for whom (this agent, or all agents in the project), has a tick for Autopilot and scheduled agents that starts empty, says what it covers, and
  takes the passphrase each time.
- **On a server** the first Allow in a tab opens **Confirm that it is you**, which repeats what is allowed. Main decides that (`needs_proof`); the tab then allows for 12 hours. Deny needs no passphrase.
- **Locked**: the card names nothing and offers Unlock. For an agent that is queued because [the key of its model](vault.md#where-a-models-key-is-securitymodel-keysts) or [the token of an MCP server](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts) is in the Vault it says which, and the goal above it is headed "Waiting for the vault". `stores/vaultRequests.ts` drops every request and entry name when the Vault locks.
- **After ten minutes** the agent goes on or ends its turn. The request stays, and the card says what an answer then does ("The agent has ended its turn and uses no running slot. If you allow this, oIDE tells it to carry on.").

A passphrase is only in the state of its dialog, never in a store, a route or a toast. Telemetry: main sends `vault_request_decided`; the card sends nothing.

## Writing and answering on a phone

In a window under 700px ([phone](phone.md)) and by touch. With a mouse in a wide window nothing differs.

- **The message box** goes from one edge of the session to the other: the text on a row of its own (at least 300px wide at
  360px, up to 30% of the visible height, then it scrolls), then Attach file, Photo from this device (web mode), Sketch,
  Attach artifact and Send. These are the same two rows as the Artifacts panel's `compact` composer. It is `sticky` at the
  lower edge, so when the keyboard leaves too little room the session scrolls under it and Send stays in view.
- **Enter on touch adds a line** and Send sends (`lib/enterKey.ts` `enterSends`; the Artifacts panel too). It follows the
  pointer, not the width: with a mouse Enter sends in a narrow window as well. On a phone with a keyboard connected,
  Ctrl/Cmd+Enter sends.
- **What it asks** (`components/phoneDock.ts` `usePhoneDock`) is scrolled into view right above the message box when it comes
  and when the keyboard opens or closes. A long command, goal or plan scrolls inside the card (20% or 30% of the visible
  height), so the buttons stay in view; Deny sits beside Allow once and Always goes under them. By touch
  neither the permission nor the Vault request shows the keys Y and D. A question form scrolls
  above its Skip and Send answer; the options and Other are 44px high. Toasts sit above the ask and the message box
  (`--toast-lift`).
- **The `/` menu and the artifact picker** take the width of the session and only the height above the message box
  (`lib/roomAbove.ts` `useRoomAbove`); rows are 44px. By touch the picker does not put the focus in its filter: that would
  open the keyboard over the list.

## Reading and steering on a phone

Under 700px ([phone](phone.md)) and by touch; at 1280px with a mouse nothing differs.

- **Header** (`components/PhoneActions.tsx`): Agents (back), the title on up to two lines, one action for the state and
  More (`···`). Everything else the desktop header has is an item of More, 44px high, in this order: Next that needs you,
  Find in transcript, Inspector, the pull request and its checks (`prMenuItems` in `components/PrLink.tsx`), Raw terminal,
  Pause, Compact… (with how full the context is), Run again, Rename…, Archive, the copy and worktree items, Delete
  permanently…. The mode menu (and the model menu of the other CLIs) stays in the meta line: it says what is set. The branch
  is not there: beside a long project name one or two letters of it were left. Inspector › Details has it in full.

  | State | Action |
  | --- | --- |
  | running, starting, needs permission, queued | Stop |
  | paused, stopped, failed, rate-limited | Resume |
  | the same, but it cannot be resumed | Run again; More › "Why it cannot be resumed" says why (a tooltip never shows for a tap) |
  | ready for review | Review |
  | archived | Unarchive |
  | turn ended, has a question, done | none: the ask card and the message box have the next step |

- **Find in transcript** opens from More (on a tablet too; a subagent's header has a search button). On a phone the bar is a
  row above the transcript with 44px Previous, Next and Close, not laid over it. With the keyboard open the session scrolls
  so that the bar is at its top, and the bar and the transcript have all of it, up to 380px. Until it closes the message box and
  "Jump to latest" are hidden (under 700px only). The box stays mounted, so its text, files and artifacts are there again.
- **A message's `···`** (`MessageMenu` in `components/rows.tsx`, by touch) opens the [right-click menu](#right-click-a-row):
  Copy text, Copy as Markdown and, on your own message, Put in composer.
- **Comment on the plan**: no mouseup ends a touch selection, so the panel follows `selectionchange` and offers Comment once
  the selection has rested for 250ms. It is a bar at the lower edge of the panel, because the phone puts its own menu
  (Copy, Share) at the selection.
- **The agent list and the Inspector** fill the session, with 44px rows and buttons and no key hints.
- **The Inspector's Terminal** has a [bar with the keys a phone's keyboard lacks](phone.md#terminals) above the keyboard, opens and
  copies links, and keeps the cursor's line in view. Every tab's Close shows, 44px.
- **Wide content**: code blocks and tables scroll inside themselves; long paths and check names wrap. Chat markdown has a
  class of its own, `oide-md-chat`, because `.oide-md` is the class of artifact documents too, and their padding applies
  wherever both stylesheets are loaded. A take's buttons wrap under its line.

## Header extras

Added 2026-11-29 (`screens/Focus/actions.ts`, `model/exportMarkdown.ts`):

- **Rename.** The pencil next to the title ("Rename agent") or a double-click turns it into an input ("Agent title",
  200 characters); Enter or blur saves through `agents.rename` (exact agent id), Esc cancels, an empty or unchanged
  title sends nothing. Works for archived agents too. Command bar: "Rename agent" (Focus only; `useRenameRequest`
  asks the header to enter edit mode after the bar has closed and restored focus).
- **Run again.** On error and stopped agents (and always on archived ones): `agents.goal`, then Spawn opens with
  the same project and goal (`navigate('spawn', { projectId, goal })`), so mode, model and techniques can be
  picked again. Command bar: "Run agent again".
- **Edit a queued agent (2026-12-02).** Until a queued agent gets its slot, the card above the composer shows its
  goal with Edit goal (`agents.setGoal`, see [agent-supervisor](agent-supervisor.md)) and its model and effort
  pickers (`agents.setModel`; before, Claude agents had none in Focus). Title (pencil) and mode (header menu) were
  already editable while queued; the goal was not even visible. Each parallel attempt is edited on its own.
- **More actions (···).** Copy transcript as Markdown (pages `agents.events` back to the first event, 5000 per page,
  at most 50 pages; `exportMarkdown` reuses `buildRows`, so it holds what the transcript shows for the lead: your
  messages, assistant text, one `> Tool:` line per call (a Bash / PowerShell / run_command line writes its full command in a fence under it, `toolCommand`), subagent lines, turn results, errors and notices, never
  thinking or partials); Copy branch name; Copy worktree path; Reveal worktree folder (`shell.revealPath`); Open
  worktree in Files. The folder actions hide once an archived agent's worktree was deleted. Command bar: "Copy
  transcript as Markdown".

## Find in transcript

Ctrl/Cmd+F (`focus.find`, rebindable), or More › Find in transcript by touch, opens a bar at the top right of the transcript (`components/TranscriptFind.tsx`,
pure matching in `model/find.ts`): input "Find in transcript", "3 of 12" (`aria-live`), Previous / Next / Close.
Enter / Shift+Enter step and wrap; Esc closes and puts focus back (while open, Esc closes the bar instead of going
back to the Wall). The key works from the transcript and the composer (`data-transcript-find`), not from other
text fields, Monaco or terminals. Matching is case-insensitive plain text over the row model, not the DOM, so
rows outside the virtual window are found: user text and attachment names, assistant Markdown source, tool
labels, notices, results, callouts, review and subagent rows (not collapsed thinking or tool output). A match
scrolls its row to the centre (pausing stick-to-bottom, so "Jump to latest" shows), outlines the row, and paints
the matched words with the CSS Custom Highlight API (no change to the row DOM). The current match is kept by row
and occurrence as events stream in. Only loaded pages are searched: "Searching loaded messages · Load older"
loads the previous page. `focus_transcript_find` is sent once when the bar closes.

## The Details tab

The inspector's first tab (called Plan until 2026-12-27; its internal id is still `plan`, so `setTab('plan')`, tips and
stored widths did not change). It answers three questions at a glance, in the order the "oIDE Design" side panel
draws them. `DetailsPanel` in `components/Inspector.tsx`:

- **Plan**: the agent's own to-do list (a filled green check for done, a bright ring and bold text for the one in
  progress, also `aria-current="step"`), then the plan from plan mode with [comments](#comment-on-the-plan). With
  neither, one quiet line: "No plan yet." The design's four generic steps are a mock and are never made up.
- **Changes**: "4 files +76 −20" from `agent.diff` and **Open Changes** (the Changes tab), then the changed files (a
  click opens Review on that file). Without changes only "No changes in this worktree yet."
- **Details**: a row only for what is known. **Board**: the title of the board of the card the agent was started for
  (`agent.autopilot`); it opens that card (`BoardLink` in `components/CardLink.tsx`; Review uses the same `CardLink`). While the title is not known it reads "Open the card"; "Deleted" when the
  board is gone. **Project**. **Branch**, in full. **Runs on**: the CLI and model, e.g. "Claude Code · Opus" (`useModelLabel` in
  `modelLabel.ts`, shared with the header's model menu). **Context**: "35% full", left out while `contextUsed` is 0
  (the CLI has not reported yet). **Vault**: the entries the agent may use and for how long ("npm publish token, this session"), "No access given" or "Locked"; only once it asked or has access.
- **Artifacts in use**, last.

Dev screenshots: `?focus=a-invoice` in the browser mock opens Focus on an agent with a card, a to-do list and changes
(`?focus=<agentId>` opens any other).

## Comment on the plan

The plan from plan mode (Inspector › Details, `components/PlanComments.tsx`) takes comments, like a review of the
plan. Select text in it and a floating **Comment** button appears under the selection ([by touch](#reading-and-steering-on-a-phone)
at the lower edge of the panel); it opens a small form
("What should change here?", Ctrl/Cmd+Enter adds, Esc cancels). Repeat for as many passages as needed. The
comments list under the plan as "Your comments · N" (quote, comment, Edit, Delete; clicking a quote selects the
passage in the plan), with a bar pinned to the bottom of the panel: an optional overall note, Discard and
**Send N comments**. Send is one `agents.send` with a `plan-feedback` `UserMessage` (`{ comments: [{ quote, body }],
note? }`, plan order); a successful send clears them.

- Drafts are per agent in `planComments.ts` (zustand, in memory for the renderer's lifetime, like the composer
  drafts): switching tabs, agents or screens keeps them; removing or archiving the agent drops them. Each keeps
  its passage as text offsets in the rendered plan (`model/planSelection.ts`, `passageOf` / `rangeAt`) and the plan
  text they belong to; the passages are painted with the CSS Custom Highlight API (`::highlight(oide-plan-comment)`,
  amber; the one being commented on `oide-plan-comment-draft`, accent) without touching the plan's DOM. When the
  agent writes a new plan, older comments stay and read "On an earlier version of the plan".
- While the lead waits for plan approval (a pending `ExitPlanMode` permission), the supervisor answers that prompt
  with **deny** and the comments as the reason (`Supervisor.answerPlanApproval`), which is how the CLI's own "keep
  planning" with feedback works: the agent stays in plan mode and revises. Otherwise the comments go as an ordinary
  message. Either way the text is `planFeedbackText` (agent-core `messages.ts`): each passage as a Markdown block
  quote with the comment under it, then "Overall note: …"; the transcript shows the same text.
- The plan-approval prompt (Start, edit automatically / Start, ask before edits / Keep planning) also offers
  **Comment on plan**, which opens the Details tab. Keep planning sends a fixed reason; comments send yours.
- Telemetry: `plan_feedback_sent` (main; comment count bucket, `has_note`), never the comments or the plan.

## Comment on a take

A video export agent's take in Focus (`TakePlayer`, under its `video_export_finish` call) takes comments at its
moments, so a reply says *where* in the video something is wrong (`components/TakeComments.tsx`).

- **Comment here** (or `C` while the player has focus; not while typing, not with Ctrl/Cmd/Alt) pauses the take,
  draws the frame on screen into a canvas (`grabFrame` in `videoFrame.ts`: a JPEG, scaled to at most 1280 px wide)
  and opens an inline editor pinned at that moment's `m:ss` ("At 0:06: what is wrong, or what do you want to ask?",
  with the frame; Ctrl/Cmd+Enter saves, Esc cancels). A comment can be a change or only a question. One editor is
  open at a time (held by the player with what is typed in it): while it has unsaved text, Comment here, `C` and
  Edit leave it open and focused and a toast says "Save or cancel the comment you are writing first."
- Saved comments show as accent markers on a thin timeline under the player (a click seeks the take there) and as a
  list: the time (also seeks), the frame thumbnail, the text, Edit and Delete; then an optional overall note,
  Discard and **Send to agent**. While the agent runs, the bar says "Sends when the agent finishes." (the message
  goes through `agents.send` as the composer's does).
- **Send to agent** sends one `text` message built by `videoCommentsMessage(take, comments, note)`:
  `Comments on take 2:` then `1. At 0:06: The logo is clipped on the left. [frame 1]`, one numbered line per
  comment in time order, then the note after a blank line. Each frame is an `image` attachment in the order of the
  comments (`[frame k]` is the k-th); frames past the attachment limits (`ATTACHMENT_LIMITS`: count, per image and
  total bytes) are left out with their reference. A successful send removes the comments that went into the
  message (and the note, if it is unchanged): one saved while the send was in flight stays. A failed send keeps
  them all, with the error toast.
- Drafts are per agent in `videoComments.ts` (zustand, in memory, like the plan comments): `{ id, take, atSec,
  body, frame? }` kept in time order (take, then moment), plus one overall note; `add / update / remove / setNote /
  clear(agentId, take?)`. Removing or archiving the agent drops them; an archived agent's takes offer no comments.
- **Frames and CORS.** The `<video>` loads with `crossOrigin="anonymous"`; `oide-video:` answers the app's own
  origin with `access-control-allow-origin` ([video export](video-export.md#playing-a-take-in-the-app-oide-video)),
  so the canvas is not tainted. Should a CORS load fail, the player loads the take once more without it: it plays,
  and its comments go without frames (`grabFrame` returns nothing for a tainted canvas). A take that fails both
  ways says it is no longer in its folder and hides Comment here.
- The video export brief tells the agent how these come: numbered, each with a time and a frame of that take
  ([video export › The brief](video-export.md#the-brief-videoexportbrief)).
- Telemetry: `artifact_video_comments_sent` (renderer; comment count bucket, `withFrames`, `withScenes`), never the
  comments, their times, their scenes, the note or the take.

## Step through a take's scenes

A take that recorded valid scenes (`VideoExportTake.scenes`, its `video/scenes.json`:
[video export › A take's scenes](video-export.md#a-takes-scenes)) can be gone through screen by screen instead of
scrubbing (`components/TakeScenes.tsx`, wired in `TakePlayer`). Without scenes (an older take, or one whose
`scenes.json` was invalid), or when the take cannot play, none of this shows and time comments work as before.

- **Scene strip** under the player: one chip per scene with its title and `m:ss–m:ss` (`sceneRange`; tenths when not
  whole), the scene playing highlighted (`aria-current`, accent border) as `timeupdate` / `seeked` move the take
  (`sceneIndexAt`: a scene holds `[startSec, endSec)`, the last one its end too; none between scenes). A chip seeks to
  the scene's start and pauses there. **Previous / Next scene** (chevrons) and `[` / `]` on the player or the strip
  (not while typing, not with Ctrl/Cmd/Alt) step to the scene before or after (`sceneStep`: from inside scene i to
  i∓1; from a gap, the nearest one that way); they are disabled at the ends. The strip scrolls itself (never the
  transcript) to keep the current chip in view. An archived agent's take steps through its scenes too.
- **Scenes** (toggle next to Comment here, `aria-pressed`): one row per scene with a frame from its middle (a click
  seeks to the scene's start), title, range and id, "On screen", "Narration" and "Shows" (its `screen`), the scene's
  comments, and **Comment on this scene** (a live agent only), which opens the editor in that row pinned at the
  scene's start with the row's frame. The frames come from a second `<video>` of the take that is never in the page
  (`useSceneFrames`: loaded once the view opens, seeked to each midpoint, drawn at most 640 px wide by `grabFrame`),
  so the person's place in the player never moves; a frame that cannot be drawn is left out. Closing the view with
  unsaved text in a row's editor keeps it open (the same rule as the other editors).
- **Scene comments** go in the same `videoComments` store with `sceneId` set: every comment made inside a scene
  carries it (Comment here or `C` while the take is in a scene, `atSec` the paused moment; a row in the Scenes view,
  `atSec` the scene's start). The editor reads "At 0:06 · Sign in in one tap: …", the list row shows "Scene: *title*".
- **The message** names the scene by its stable id, title and range, so the agent finds it in `video/scenes.json`:
  `1. At 0:06 · Scene sign-in "Sign in in one tap" (0:04–0:09): The button is hard to read. [frame 1]`. A time
  comment outside every scene reads as before (`2. At 0:21: …`). The video brief describes this line.
- Dev: `?video=demo` gives take 2 five scenes (take 1 none), so the strip and the Scenes view show in `pnpm dev`.

## Decisions and deviations

- Inspector basis 320px (canvas 300); at its default 340px and below the tabs tighten their padding, and below 320px
  their text goes to 11.5px too (container queries), so all five stay on one row at the 300px minimum, also with a
  three-digit Subagents count. Should they still not fit (extension tabs), the row wraps; a tab name is never cut off.
- With a session column under 700px (a container query on `<main>`) the header's rows get shorter (title and meta truncate, the model family and the word "worktree" drop, Raw terminal /
  Pause / "Context" show only their icon with the words kept as accessible names); subagent cards
  stay one row ("Subagent" and "routed as" drop, the name truncates).
- The agent list is the oIDE Design's one-line rows, not the canvas's cards; the project, context meter and second line went
  with the cards (the tooltip, the header). The J / K / N hints, which the design leaves out, stay pinned at the bottom.
- A subagent id the agent does not have falls back to the lead view (the route is replaced); so does a background command id.
- The lead header adds the model family ("Opus"), which the brief asks for and the canvas omits.
- The routing line is derived from the tiers seen ("Opus leads and routes each task. Simple goes to Haiku,
  standard to Sonnet."); the canvas's "Balanced focus" preset name is not in `AgentSummary`.
- Stop subagent explains that it takes effect at its next tool call (open question 9) in a tooltip and a toast.
- Slash commands: the CLI's `slash_commands` from init (protocol `init.slashCommands`, filled by agent-core's
  parser: strings only, leading `/` dropped, de-duplicated); until reported, the 2.1.325 list `compact, context, init`. Only known commands are sent as `command`
  messages; `/compact` always goes through the confirm. See [Slash menu](#slash-menu).
- Tool errors show a red dot (the canvas draws only done / running / needs-you).

## Slash menu

`components/SlashMenu.tsx` (`useSlashMenu` + `SlashMenu`) over `lib/slash.ts`. A CLI with claude.ai connectors
reports ~100 commands, most of them MCP prompts (`mcp__claude_ai_HubSpot__check-database-status`); the old
menu wrapped them into each other. Now:

- One 28px row per command, never wrapping: the label in JetBrains Mono 12px, truncated, the full `/command`
  (and description) in the row's `title`; the description (built-ins only; the CLI gives none for the rest)
  right-aligned in Inter 12px ink-3, truncated.
- Groups: **Claude Code** (built-ins, CLI order), **Skills and custom commands**, `<plugin> (plugin)` for
  `plugin:command`, then one group per MCP server: `mcp__<server>__<prompt>` → "<Server> (MCP)" (a
  `claude_ai_` prefix dropped, underscores shown as spaces) with the prompt name as the label. Groups A–Z.
- Filter as you type after `/`: prefix of the command or label first, then a word of the label or the
  server/plugin name (`/hub` lists HubSpot's prompts), then substrings; fuzzy letters-in-order only when
  nothing matches better. Groups stay together, the group with the best match first. The header shows
  "96 commands" or "12 of 96" (polite live region).
- Card popup (border line-3, radius 10, shadow-dialog), list capped at 264px (popup about 320px) and scrolls;
  footer hint row. Up/Down (wrap), PageUp/PageDown (8 rows), Home/End, Enter/Tab insert `/<command> ` (not
  sent), Esc closes until the text changes; hover moves the highlight, click picks. The active row (and its
  group header when it is the group's first row) is scrolled into view. `/compact` picked from the menu
  opens the compact confirm instead.
- ARIA: the textarea is a `combobox` (`aria-expanded`, `aria-controls`, `aria-activedescendant`); the list
  is a `listbox` of `group`s labelled by their headers; rows are `option`s.
- The Wall's reply box has no `/` commands, so it does not use the menu.

## Attachments

Focus composer, Wall question reply and Spawn's goal share `components/Attachments.tsx` (`useAttachments`,
`AttachmentTray`, `AttachFileButton`, `SketchButton`, `MessageAttachments`) and `lib/attachments.ts`.

- **Paste** (Ctrl/Cmd+V of a screenshot): PNG/JPEG/GIF/WebP images are read in the renderer as base64
  (named "Pasted image N.png"); they never touch disk except as the message payload. **Drop** files on the
  input: images the same way, other files through preload's `attachDropped` (below). **Attach file**
  (paperclip): `dialog.pickFiles`, the native multi-file picker. **Sketch** (pencil, next to it): draw in an
  Excalidraw canvas and attach the drawing as `sketch.png`; its tray chip has **Edit sketch** to reopen
  the drawing (see [Sketch](screen-artifacts.md#sketch)).
- **Photo from this device** (web mode only, beside Attach file wherever that is): a real file input for PNG, JPEG, GIF and
  WebP, the phone's camera included. Attach file shows the server's files there. The images take the way of a pasted one
  (`addFiles(files, 'photos')`), with its limits; anything else is refused with the reason, never sent through preload.
  The input names the four types, so an iPhone is asked for JPEG instead of HEIC.
- Chips: thumbnail (images) or file icon, name (truncated; full name and path in the tooltip), size, remove
  button. Clicking an image's thumbnail opens it at full size in `ImagePreviewDialog` (portaled; Esc closes only
  the preview, so the Spawn dialog under it stays open). The same dialog opens sent images in the transcript. Limits, checked here and again in main: images at most 5 MB each and 20 MB together, files at most
  25 MB, at most 10 per message; a refusal shows under the input (`role="alert"`).
- Sending: `UserMessage` `text` (and `artifact`) carry `attachments`; a send with only attachments says
  "See the attached image.". A message with attachments is never a slash command. Spawn sends them as
  `AgentSpec.attachments`.
- Main (`services/attachments.ts`): `validateAttachments` on every `agents.send` / `agents.spawn` (image bytes
  sniffed and matched to the declared type; file paths must be picked or dropped this session, or inside the
  agent's worktree; sizes from `stat`, never from the renderer). Those of a goal are saved until the agent starts,
  also over a restart ([agent-supervisor](agent-supervisor.md)). Files are copied to
  `<agent folder>/.oide/attachments/<UTC timestamp>-<safe name>` and `/.oide/attachments/` is added to the
  repo's `info/exclude` (`git rev-parse --git-path info/exclude`: the common one for linked worktrees; never
  `.gitignore`). Project-folder agents use the same folder in the project. The message text names each copy
  by its relative path; images go as stream-json image blocks (see [cli-integration](cli-integration.md)).
- Drops: preload's `window.oide.attachDropped(files)` takes only real `File` objects, reads their paths with
  `webUtils.getPathForFile` (empty for a File the page built) and sends them on the preload-only
  `IPC_DROP_CHANNEL`; main checks the sender frame, registers the paths as picked and answers with
  `PickedAttachments`. Page code cannot send a path there itself.
- Transcript: the `user-text` event stores the attachments (images inline), so a user bubble shows image
  thumbnails (click: a portaled dialog with the full image) and file chips.

## Protocol additions

- `init` event: optional `slashCommands: string[]`, filled from `system/init.slash_commands` (`parser.ts`).
- `MessageAttachment` (`image` {mediaType, dataBase64, name?} | `file` {path, name, size}) and `ATTACHMENT_LIMITS`;
  optional `attachments` on `UserMessage` `text` / `artifact`, on `AgentSpec` and on the `user-text` event;
  `dialog.pickFiles` returns `PickedAttachments`; `IPC_DROP_CHANNEL` and `OideBridge.attachDropped`.
- The artifact message (`ArtifactMessage` in `packages/protocol/src/agent.ts`) carries `artifactIds`: 1 to
  `MESSAGE_ARTIFACT_LIMIT` (10) ids, no duplicates, in the order picked, with an optional `note`. A stored
  message with the old single `artifactId` still parses and becomes `artifactIds: [artifactId]`; one with
  neither field, or both, is refused. `composeMessage({ text, artifactIds })` builds it (the Composer passes the
  one picked artifact today). `toStreamJson` (`agent-core/src/messages.ts`) writes one artifact exactly as before
  ("Use this oIDE artifact …"); several become "Use these oIDE artifacts:" and one `- describeArtifact(…)` line
  each (boards keep the `board_read` / `board_update` wording), in the CLI's own tool names (`OideToolName`:
  `mcp__oide__…` for Claude Code and Codex, `mcp_oide_…` for agy), then the note. The transcript's user bubble
  reads "Artifact <id>" or "Artifacts <id>, <id>". Main counts them in `artifacts_attached` (bucket only).
- `AgentSummary.interruptedPermission { toolName, summary?, at }`: the prompt that was open when oIDE quit
  (the broker denies it with `permission-resolved.reason: 'quit'`). Focus shows "oIDE closed while waiting for
  your answer; send a message to continue." above the composer until the user sends a message (the reducer
  clears it on the lead's next `user-text`). `Resumed.test.tsx` covers the note and the `/` menu.
- A prompt the CLI gave up on (`permission-resolved.reason: 'expired'`, [cli-integration.md](cli-integration.md#permission-prompt-tool-contract))
  is one amber notice in the transcript: "The permission request expired before it was answered: Run npm test"
  (`permissionExpiredText` in `@oide/protocol`). An answered prompt gets no line of its own.

## Mock data (`lib/mock/focus.ts`)

`a-bridge` reports `MOCK_SLASH_COMMANDS` (96 commands, mostly MCP prompts) for the `/` menu; `agents.send`
echoes text messages (with attachments) into the transcript; `dialog.pickFiles` returns a pretend PDF.
`a-bridge` reproduces the canvas (lead, three subagents with tagged events, todos, pending prompt with
`toolUseId`, plan usage 38% weekly, a running dev server and a failed test run as background commands with the dev server's launching Bash line); `a-shell` has ~5,000 generated events for virtualization and
paging, and streams a demo reply every 20 s; `a-invoice` and `a-webhook` cover question and review.
A pretend shell answers `terminal.*`; `scripts.list` returns six pnpm scripts and `terminal.runScript` echoes the command.

## Header and composer details
- **Pause and Resume.** Pause shows only while the agent is running, starting, waiting on a permission
  or queued (queued is disabled). When a paused, stopped, error or rate-limited session cannot resume
  (`resumeBlocked`, e.g. its worktree is gone), the header shows a focusable `aria-disabled` Resume whose
  tooltip gives the reason, instead of an enabled Pause that does nothing.
- **Permission prompt keys.** The Allow and Deny hints come from `useShortcutLabel('permission.allow' |
  'permission.deny')`, so they follow a rebinding in Settings > Keys, the same as the Wall tile.
- **Attach artifact popover** (`components/ArtifactPicker.tsx`, reused by other composers). A filter
  field on top, then a multi-select listbox (`aria-multiselectable`) of title and kind, then **Attach N**
  and **Cancel**. The filter takes focus when it opens, so Esc closes it instead of running `view.back`.
  ArrowDown goes from the filter into the list, Space ticks a row, Enter attaches what is ticked (on a
  row with nothing ticked, that row), Esc or Cancel close it and return focus to the trigger, attaching
  returns it to the message box, and the trigger button toggles it closed. Props: `exclude` hides the
  artifacts already attached and the host's own artifact; `max` is how many more it may add (the
  per-message limit less what is attached): at that count the other rows are disabled and a note says
  "Up to 10 artifacts per message". Picking again adds to the chips.
  `inline` renders it inside a panel instead (a group, full width, no outside-click close), with `verb`
  ("Add"), `limitNote` and `allTakenNote`: the Context row of Spawn and Plan with an agent uses it
  ([screen-spawn](screen-spawn.md)).

## Tests

`model/transcript.test.ts` (row mapping, Read merge, the recorded image Read giving no user row, `readImagePath`, subagent cards and filtering, steps, diff,
5k events < 200 ms), `model/focus.test.ts` (composer shapes, mode cycle, token share,
timeline, history merge), `Focus.test.tsx` (jsdom: permission answers use the exact id, Y/D once,
composer sends text / command / artifact, Review diff and Open PR above the composer only once the work waits for review, composer drafts (kept across agent switches and remounts, cleared by a successful send, kept on failure, dropped with the agent), /compact asks, queued disables, Shift+Tab and the header mode menu → `agents.setMode`,
subagent view and Stop subagent, a subagent row's right-click menu (no Stop once done; Stop marks the header's button), background commands (sidebar rows and Finished disclosure, the command view with output and Stop through the confirm, a finished one's exit code and no Stop, a failed Stop's error, the Subagents tab section and count, unknown id, a command row's menu), the agent list (groups and counts, scope and the open agent off the line, J and K order and scrolling, focus kept on a row and in the tree when an agent changes group, subagent counts), Back and Esc from each view, compact confirm, the queued goal card: shows and saves an edited goal,
Esc cancels, a `conflict` closes the editor, an open edit survives switching agents and is dropped with a toast
when the agent starts, model picker, paused before it started, not offered once it ran or for a reviewer). Virtualized rows do not render in jsdom;
the Playwright check covers them. `components/CaptureShot.test.tsx` (capture screenshots; an image Read shows its
image and opens the preview, `src/a.ts` none, merged Reads a strip). `components/Transcript.test.tsx` also covers
the row menus: Copy command on a Bash line, Copy path and Open in Files on an agy `write_file` line, Open in Files
disabled outside the worktree, Put in composer (fills the draft, keeps one already typed), the agent's message
menu, and a right-click over selected text left to the native menu; `model/focus.test.ts` covers
`toolCallTarget` and `worktreeRelativePath`.
`components/AutoBlocked.test.tsx`: a tool line Auto mode blocked reads "Blocked by Auto mode" (from the `auto-denied` event or from `summary.autoBlocked` alone) with the classifier's reason when expanded, a person's deny does not; the banner's Retry and ask me sets `default` then sends one message (never `bypassPermissions`), Dismiss hides it until a new block, never on an archived agent. `Focus.test.tsx` shows the banner above the composer and hides it while a prompt waits.

`components/AskCard.test.tsx` (the whole Focus screen): each ask and none, Y with the exact request id, the group button (each agent its own id, once; the scope; no group for a tool `allowedFromTile` refuses), the error's reason and why it cannot resume, the merge, what the ready card may claim (skipped checks, an old or withdrawn prediction, no commits), focus after an answer, and both reasons the message field is disabled.

The Vault request: `components/VaultCard.test.tsx` (the whole Focus screen: a command, a web request, an SSH host and its keys, a use outside the entry, hidden characters, a very long
command, locked, an ended turn, the first 700 ms, keys, both dialogs, the transcript line, the Details row), `model/vaultCall.test.ts`, `lib/visibleText.test.tsx`.
E2E with fake-claude's `mcp-tool` scenario (`e2e/vault-ask.ts`): `vault-approve.spec.ts` (the desktop app, also in Auto and Bypass), `web-vault.spec.ts` (the passphrase, once per tab)
and `phone-vault.spec.ts` (390 × 844). In a research and a planning conversation: `vault-artifact-agents.spec.ts`, and one research in `phone-vault.spec.ts`.

`SidePanels.test.tsx` (the whole Focus screen): each panel opens from its button, takes the focus, closes with Esc, × or a
pick, and gives the focus back to its button; Esc leaves Focus only after that; nothing opens in a wide window; Y and D under an open panel; the shell's focus and F6.

Slash menu and attachments: `lib/slash.test.ts` (grouping, labels, scoring, filter order),
`components/Attachments.test.tsx` (pending image preview from the tray and the Spawn context row; Photo from this device: web
mode only, types, refusals),
`components/SlashMenu.test.tsx` (~100 commands, rows, ARIA, filter and count, arrows/Page/Home/End with scroll
into view, Enter/Tab insert, Esc, hover and click), `Focus.test.tsx` (pasted screenshot sent as an image
attachment, 5 MB refusal, Attach file), `main/services/attachments.test.ts` (picked or worktree paths only, image
sniffing and limits, copies and `info/exclude`), agent-core `messages.test.ts` (content blocks) and
`supervisor.test.ts` (images through fake-claude, Spawn files materialized, stored spec without attachments),
`e2e/attachments.spec.ts` (paste in the real app: fake-claude's stdin has the image block; thumbnail and dialog
in the transcript).

On a phone: `e2e/phone-focus.spec.ts` (built web server, 390 and 360px, touch, and 420px high for the keyboard): the message
box and Enter, a photo that reaches the CLI and two refused files, Sketch drawn with a finger, the `/` menu and the picker, a
permission with a long command and a question with four options and Other. `Composer.test.tsx`, `ArtifactPicker.test.tsx`,
`SlashMenu.test.tsx`, `SketchDialog.test.tsx` and `QuestionPrompt.test.tsx` have the same by unit (`lib/mediaTestHelper.ts`).
`e2e/phone-focus-read.spec.ts`: the header and all of More for a running, stopped, failed and archived agent, find with the
keyboard open, a message's `···` (the real clipboard), a plan comment that reaches the agent, the agent list, the Inspector
and wide content. By unit: `SessionHeader.test.tsx` (the action and the items of More per state), `Find.test.tsx`,
`Transcript.test.tsx`, `PlanComments.test.tsx`, `TakePlayer.test.tsx`, `Inspector.test.tsx`, `SidePanels.test.tsx`.
`e2e/phone-terminal.spec.ts`: the Inspector's Terminal by touch; by unit `components/terminal/*.test.ts(x)`.

The Details tab: `components/Inspector.test.tsx` (sections and tabs in order, an agent with and without a card, the
Board row opening the card, a board that cannot be read or is deleted, the other CLIs' names, unknown context, to-do
marks, no plan, the changes line and Open Changes, no changes).

Comment on the plan: `components/PlanComments.test.tsx` (jsdom: offsets across elements, select → Comment →
Add, plan order, Send makes one `plan-feedback` and clears, edit / delete / Esc, the plan-approval hint, per-agent
drafts and older-plan comments), agent-core `messages.test.ts` (`planFeedbackText`) and `supervisor.test.ts`
(fake-claude `plan-approval` scenario: comments deny the pending ExitPlanMode and the agent keeps planning; with
nothing pending they go as a message).

Comment on a take: `videoComments.test.ts` (the store: time order, update / remove / clear by take, per-agent
isolation, an agent leaving the Wall), `model/videoComments.test.ts` (`videoCommentsMessage`: numbering, `m:ss`, the
note, `[frame k]` in attachment order, a question-only comment, the attachment limits) and
`components/TakeComments.test.tsx` (jsdom with a stubbed canvas: Comment here pauses and draws a 1280 px frame, the
editor at the moment, `C`, Save adds a marker and a row, markers and times seek, edit / delete, Send makes one
`agents.send` with N image attachments, clears and reports a bucket; a failed send keeps them; the running hint; a
tainted canvas saves no frame; none on an archived agent; a comment saved during the send stays; an editor with
unsaved text is never replaced). E2E `artifact-video-export.spec.ts` runs it on a real take in Electron from the
app's `file://` origin (as packaged): the take loads over `oide-video:` with CORS (no reload without it), the
video draws into a canvas that reads back, and the thumbnail matches it on a 4×4 colour grid.

## Known gaps

- Multi-image recognition was not confirmed on Haiku with the real CLI (see [cli-integration](cli-integration.md)).

- Scroll-position keeping on prepend is approximate while new rows are still being measured.
- "Always in &lt;project&gt;" does not show the rule it will save except in a tooltip.
- Agent tools lists enabled extensions only; MCP servers from Add custom are not shown.

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `focus.inspector` (what each inspector tab holds), `focus.composer` (/ commands, attaching files and artifacts) and `focus.plan-comments` (select text in the plan to comment).
