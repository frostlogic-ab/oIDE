# ADR 0059: An orchestrator agent the person talks to

- Status: accepted
- Date: 2026-12-21 (decisions made with the person on 2026-12-16)
- Departs from: the build brief (the person drives oIDE through its screens; every agent works on a task in a
  project) and CLAUDE.md hard rule 4 with the paragraph on other CLIs (no direct call to a vendor's model API), for
  one opt-in voice exception. Builds on ADR 0017 (artifact agents in a scratch folder, and its 2026-12-07 amendment:
  no Max running slot), ADR 0024 (Max running), ADR 0025 (web mode), ADR 0027 (agents start agents), ADR 0030 and
  ADR 0040 (other CLIs), ADR 0011 (telemetry) and ADR 0052 (Kokoro, the local voice).

## Context
The person should be able to run oIDE by talking to one agent instead of clicking through it: "Create a design for
this brief". That agent creates the artifact, asks its questions by voice, then writes the instruction into the
artifact agent's chat. OpenAI's Skydive and the open-source Freefall (github.com/walidboulanouar/freefall) do this
for any app by driving the screen with mouse and keyboard. oIDE owns its app, so it can do better: the orchestrator
calls oIDE directly and never looks at the screen.

A turn of a CLI agent takes a few seconds, which is fine for commands but slow for conversation; the person also
wants an option to talk with a fast realtime voice model while the CLI does the work. That would be a direct call to
a vendor's model API, which hard rule 4 and the rule for other CLIs forbid.

## Decision
1. **What it is.** One orchestrator per computer. It is an ordinary oIDE agent on the user's own, unmodified CLI
   (Claude Code, Codex or Antigravity; hard rules 1 and 4) with `AgentSpec.kind: 'orchestrator'`, set by main's
   orchestrator service only and refused from Spawn and from agents. It works in an empty scratch folder
   `<userData>/orchestrator/<agentId>`, like artifact agents (ADR 0017), never in a repo. Its system prompt is
   `orchestratorContract(...)` in `packages/protocol/src/orchestrator.ts`.
2. **Where it lives.** It is not on the Wall, in Focus's agent list or in Max running counts. A highlighted button on
   the right of the top bar, on every screen, opens its transcript and chat.
3. **No limits: parity with the person.** It can do everything the person can do in oIDE: change settings, comment
   on designs, move cards, review and merge, and so on. It finds commands with `oide_commands` and acts with
   `oide_invoke` over the whole IPC `Commands` registry, through the same router the renderer uses (Zod-validated
   input, the same path checks), with no allow-list. New features reach it automatically.
4. **It composes workflows; no fixed playbooks** (comments of 2026-12-16 on the card). It is the person's guide to
   building software with oIDE. It knows oIDE's features from a feature map (what each is for, when not to use it,
   what it needs and produces, what it feeds) and reads the user docs through `oide_guide`. For each task it
   composes the lightest workflow that fits, proposes it and re-plans as things change. It works out where the
   person is from live state (`project_status`), not from memory. Spec → design → board → repo → Autopilot is one
   good plan for a new app, not a script.
5. **Two ways of working.** In **drive** mode it takes over the window: it routes to where the person would act,
   highlights each change, and the person's own input pauses it. In **background** mode it works without moving the
   window. Settings › Orchestrator holds the default (`presentation`, default `drive`); the person can pick per
   request ("show me", "in the background").
6. **Trust boundary: an accepted risk.** Text from agents, cards, artifacts and project files can reach it and could
   steer it. The person accepted that risk. No limit is placed on the orchestrator beyond the voice approval
   countdown. Its contract still says to treat that text as data and to take instructions only from the person.
7. **Max running.** It takes no Max running slot (`takesRunningSlot` is false for `kind: 'orchestrator'`), the same
   as artifact agents (ADR 0017 amendment 2026-12-07). The agents it starts are ordinary agents and still count and
   queue as today (hard rule 6).
8. **Voice approvals follow the Freefall pattern.** A countdown pill with Cancel and Now, for permission Allows and
   for the commands in `CONFIRM_COMMANDS` (whatever the UI asks the person to confirm; the list does not exist yet:
   the voice approvals card creates it). A risky action goes ahead
   when the countdown ends unless the person cancels (Cancel, Esc, or a cancel word: "cancel", "stop", "wait", "no",
   matched in oIDE). The length is `confirmSeconds`, 3 to 15, default 5. With no window and no voice session to show
   it, every confirmation is denied. Before a risky action the orchestrator says in one sentence what it is about to
   do.
9. **Voice is local by default.** Speech-to-text runs on the device (push-to-talk; an optional local wake word).
   Speech out is Kokoro, as for video export (ADR 0052). In local mode no audio is stored or sent anywhere.
10. **Exception: an optional cloud realtime voice model, for this use only.** As an opt-in setting
    (`voiceMode: 'openai-realtime' | 'gemini-live'`), a cloud realtime voice model (OpenAI Realtime or Gemini Live)
    on the person's own API key may sit in front of the orchestrator. It is the only direct call to a vendor's model
    API that oIDE makes. It is limited to voice: its only tool is `orchestrator_send`, and every action still runs
    through the person's own CLI. Approvals and cancel words are still decided in oIDE, on the provider's input
    transcript; the realtime model cannot answer a prompt. It is off by default, says that audio and replies leave
    the computer and are billed to the person's key, and has its own key, stored with Electron `safeStorage`
    (`orchestrator.setRealtimeKey`), never in settings, never logged, never in an agent's environment, and never a
    CLI's credentials (hard rule 3 holds; the credentials test still runs). Its instructions are
    `realtimeVoiceInstructions(...)`. On a web server too since 2026-12-27 (see the amendment).
11. **Desktop first.** In web mode (ADR 0025) every `orchestrator.*` command answers `unavailable` for now. Until
    the orchestrator service card lands, they answer `unavailable` on the desktop too (`main/handlers/orchestrator.ts`).
12. **Contract.** `packages/protocol/src/orchestrator.ts` holds `OrchestratorSettings` (strict: an extra key, an API
    key included, is refused), `orchestratorContract`, `realtimeVoiceInstructions`, and the IPC payloads of
    `orchestrator.start`, `orchestrator.stop`, `orchestrator.send { text, source: 'voice' | 'text' }`,
    `orchestrator.status`, `orchestrator.setRealtimeKey { provider, key | null }` and the `orchestrator.event` push.
13. **Telemetry** (ADR 0011): `orchestrator_started` (CLI, voice mode, default presentation), `orchestrator_turn`
    (source, tool-call count bucket), `orchestrator_invoke` (the registered command name and whether it succeeded)
    and `orchestrator_confirmation` (allowed, cancelled or denied-no-ui; permission or command). Never transcript
    text, replies, command input or output, or the key.

## Consequences
- The person can run oIDE by voice or by text, and every feature added to the IPC registry is reachable by the
  orchestrator without extra work. The flip side: once the voice approvals card has created `CONFIRM_COMMANDS`
  (it does not exist yet), a new command with a destructive effect must be listed there (where the UI asks for
  confirmation), or the orchestrator runs it with no countdown.
- Parity with no allow-list plus text from agents and files reaching it is a prompt-injection surface. It is
  accepted by the person; the countdown on risky actions and the contract's "treat it as data" are the only guards.
  A later ADR can narrow it if it proves a problem.
- Because it holds no Max running slot, the orchestrator is always available even when every slot is busy; the
  agents it starts queue like any other, so plan limits still hold.
- The cloud realtime exception is narrow by construction (one tool, its own key, voice only, opt-in, off by
  default), and CLAUDE.md names it under hard rule 4 so no later change widens it by accident. Any other direct model
  call still needs its own ADR.
- Web mode gets no orchestrator for now: a microphone, a global push-to-talk shortcut and drive mode belong to the
  desktop window.
- Later cards build on this contract: the main orchestrator service, its MCP tools (`oide_commands`, `oide_invoke`,
  `ui_open`, starting artifact agents and messaging agents as the person), voice in and out, voice approvals, the
  Settings › Orchestrator tab, the feature map and guide, and the cloud realtime voice model.

## Amendment 2026-12-21: voice approvals

The voice approvals card created `CONFIRM_COMMANDS` (`packages/protocol/src/orchestrator-approvals.ts`) and the
orchestrator-only tools `prompts_list` / `prompt_answer`. A cancelled countdown on a permission Allow (and one nobody
could see, `denied-no-ui`) denies the prompt rather than leaving it open, so a misheard "yes" ends as the person meant.
The orchestrator's own prompts stay with the person. Details: [orchestrator](../wiki/pages/orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts).

## Amendment 2026-12-21: the cloud realtime voice

The cloud realtime card built Decision 10 (`main/voice/realtime/`, wiki [realtime voice](../wiki/pages/realtime-voice.md)).
Details the decision did not settle:

- **Connection lifetime.** "Open only while listening" includes saying the answer: after the person stops talking, the
  connection stays until the model and the orchestrator are done and 10 s pass with nothing new (at most 2 minutes).
  No audio is sent in that time. Esc closes it at once.
- **The wake word stays on the device** in every voice mode. After a bare "Hey oIDE", what follows streams as audio;
  "Hey oIDE, …" in one breath is transcribed on the device and only the words after the wake word go to the provider,
  as text. No audio of the wake word is sent.
- **Esc twice** (and Stop) close the connection through voice out's `orchestrator.interrupt`, also while the
  orchestrator is idle and the cloud voice talks.
- **Lines it cannot say** (the fallback's line, a reply it took but could not say before its connection closed) are
  said in the window with an on-device system voice, never added to the orchestrator's conversation.
- **Telling a refused key from an unreachable provider.** A failed WebSocket handshake gives no status, so main asks
  the same provider's model list (`GET /v1/models` on the same key) once to classify it. It is the only other call,
  to the same provider, on the same key, with no content; it decides only which fallback toast to show.
- **Auth on the socket.** OpenAI's key travels in the WebSocket subprotocol (`openai-insecure-api-key.<key>`), as main's
  WHATWG WebSocket cannot set headers; Gemini's in the URL. Neither is ever logged (the service scrubs both forms).
- **Only one reader.** The key is read by `RealtimeVoiceService` alone; `test/realtime-voice-key.test.ts` fails the
  build otherwise.

## Amendment 2026-12-21: Bypass all permissions

[ADR 0063](0063-the-orchestrator-can-skip-its-approvals-when-the.md) amends Decision 8: a setting only the person can
change (`orchestrator.bypassApprovals`, off by default) skips the countdowns and has oIDE allow the orchestrator's own
prompts, except its questions and edits of protected paths.

## Amendment 2026-12-23: a session that renews itself

[ADR 0066](0066-renew-the-orchestrator-s-session-with-a-note.md): the one conversation is no longer one CLI session. When
its context is large or its cache cold, oIDE goes on in a fresh session that starts from a note oIDE writes. The agent and
the thread the person sees stay the same.

## Amendment 2026-12-27: the orchestrator in web mode, by typing

Decision 11 left web mode ([ADR 0025](0025-web-mode.md)) out of the first version. The orchestrator runs on the person's
own CLI, which a server already runs for every other agent, so that ends: every `orchestrator.*` command answers on a
server as on the desktop, and it starts with the server when the setting is on.

- **One orchestrator per server, shared by every tab.** One conversation, one set of plans, one countdown: each tab shows
  them live, and any tab can type, Stop, or answer the countdown with Cancel or Now. The first answer counts.
- **Anyone who passes the proxy can use it**, and can turn on Bypass all permissions
  ([ADR 0063](0063-the-orchestrator-can-skip-its-approvals-when-the.md)): "only the person changes it" means, on a server,
  anyone the proxy lets in. It gives them nothing new, as they already control oIDE and can run commands on the server.
  The orchestrator itself still cannot change that setting or answer oIDE's own dialogs (`web.dialogAnswer`).
- **A countdown needs a connected tab.** With none it ends `denied-no-ui`, as with no window on the desktop.
- **Voice is not there yet.** The server reports it unavailable, so the button offers no push to talk and Settings ›
  Orchestrator says so in one line. Drive mode holds one tab per drive,
  the one the person asked in: only it moves, shows the banner and can pause. When it disconnects the drive ends, and the
  rest of the request runs in the background.

## Amendment 2026-12-27: the cloud realtime voice in web mode

Decision 10's voice now works on a web server ([ADR 0025](0025-web-mode.md)) as on the desktop. The server holds the
connection to the provider; the browser only talks to the server. Nothing else of Decision 10 changes: opt-in, one tool,
voice only, approvals decided in oIDE.

- **One window hears it.** `realtime.event` goes to the browser tab, or the desktop window, that holds the voice session, and
  to it alone. A session in another one takes the open connection over: the first falls silent, and the rest of an answer
  meant for it is dropped.
- **It closes with that window or tab.** An open connection is billed, and nobody would hear the answer. A dropped event
  stream counts as gone, so a short network failure cuts the answer; the orchestrator's reply is still in its panel.
- **The key belongs to the server.** It is kept as the server keeps every secret: encrypted in the profile, with the key file
  beside it (ADR 0025), not in a keychain. Everyone who can sign in to the server talks on it. Settings says both.
- **The key crosses the network once**, from the page to the server when it is saved. Over plain HTTP on an address that is
  not localhost, Settings warns before that. It does not refuse: the network may be the person's own.
- **The key rules hold**: `RealtimeVoiceService` is the only reader, and the key is never logged, returned to a page or put in
  an agent's environment.
- **The fallback's line** is said by the browser with a voice of the person's own system, as in the desktop window. A
  browser with none stays silent; the message on screen says the same.

## Amendment 2026-12-27: the person's input no longer stops the request

Decision 5 let the person's own input pause a drive: every change was refused, and the orchestrator asked whether to go on.
One click to look at something stopped a request several times over. Now:

- **The window is the person's at once, and the request goes on in the background**, as when a driven browser tab closes. A
  command that was waiting for the window runs instead of being refused, an approval of cards too.
- **Nothing is approved more easily.** Countdowns, native confirmations and the person's-own-turn rule apply as before.
- **Only native file and folder dialogs are refused meanwhile**: a picker, or an export that asks where to save. One would open over what the person does; the orchestrator is told why.
- **The window moves again only when the person wants it to**: they press Show me again in the banner, or make a new request.
  A later turn of the same request does not move it.
- **To stop it**, the person presses Stop or Esc twice, or says "stop". Looking around is no longer a way to stop it: the
  accepted cost is that a step may run just after a click that was meant to hold it back.

## Amendment 2026-12-27: one question, not two

Decision 8 put a countdown before every command in `CONFIRM_COMMANDS`, also before those that then ask in main's own native
dialog. The person was asked twice about one thing: whoever let the countdown run out believed the step was done and could
miss the dialog, and being asked twice teaches people to click through questions. Now:

- **The native dialog is the only question when it is certain.** It is the stronger one: it shows the whole change, it waits,
  and its default is Cancel. Main decides this per call, from the command, its input and the state it depends on.
- **Certain means two things**: the handler would open its dialog now, before it changes anything, and the dialog tells the
  person every change of the call. A settings patch that also changes something its dialog does not name counts down.
- **In any doubt the countdown stays.** No command runs with neither question; a test runs every entry of `CONFIRM_COMMANDS`.
- **The promise holds until the dialog opens.** If its question was answered meanwhile by another call (two first schedules
  at once), the command asks anyway or is refused; it never goes ahead because its countdown was skipped.
- **With no window** to show the dialog, the countdown rule of Decision 8 applies as before.
- **A no in the dialog is a refusal** to the orchestrator, as a cancelled countdown is, and its panel says when a dialog waits.

The accepted cost: a spoken "cancel" stops a countdown but does not answer a dialog, so for these commands the person clicks.
They had to click before too, after the countdown.

## Amendment 2026-12-29: a home of its own, not one of the person's projects

The agents table needs a project, so the orchestrator was filed under the most recently opened one. With no project it
refused to start, so nobody could talk to it during setup; and removing that project deleted it and its thread. Now:

- **It has one reserved row in `projects`** (`ORCHESTRATOR_HOME_ID`, on `<userData>/orchestrator`), made when it first
  starts. `ProjectsRepo` leaves it out of every read and write, so nothing that lists, counts, watches, trusts, renames or
  removes projects can reach it, and new code cannot forget to. Only `orchestratorHome` returns it. It is never trusted,
  and a folder inside `<userData>/orchestrator` cannot be opened, created or cloned into as a project.
- **Rejected: a nullable `agents.project_id`.** Every reader of an agent's project, in main and in the window, would have to
  handle its absence, and SQLite would rebuild the table all events hang on.
- **An orchestrator from before moves there** (migration 26), archived ones too, with its session and thread. The migration
  also makes an older oIDE refuse the database: it would list the row, and removing it there would delete the thread.
- **What it starts still works in a real project.** `agents_start` uses the project of the card's board, else the most
  recently opened one, and keeps the one the person was asked about. With none open it is refused and told to offer to add
  one. A new artifact goes to the most recently opened project, else to Personal.
- **The accepted costs.** An archived orchestrator is no longer in the Wall's Archived list (its thread is in the panel).
  In Usage its tokens count in the totals and per model, not under By project or Flow.
