# Autopilot dispatch

The board is the queue. With Autopilot on for a [kanban board](kanban-boards.md), oIDE starts an agent
for the next card a person approved into the board's queue column, whenever there is room, with no
click. Decision: [ADR 0039](../../adr/0039-autopilot-dispatch.md). It is the second station of the
Autopilot line sketched in [software-factory-gap](software-factory-gap.md); the first is the
[verification gate](verification.md#the-verification-gate), the last is landing
([ADR 0038](../../adr/0038-landing-policy.md), [verification](verification.md#landing-open-the-pull-request-once-verified)).
How the stations fit together is tested in one run: [The line, end to end](#the-line-end-to-end).

Code: `apps/desktop/src/main/services/autopilot.ts` (`AutopilotService`, created in `services/core.ts`
next to `AgentStarterService`), `packages/protocol/src/autopilot.ts` (hold reasons, listed in `autopilot-holds.ts`; status schema,
constants), IPC handlers `apps/desktop/src/main/handlers/autopilot.ts`, renderer store
`stores/autopilot.ts`.

## When a card starts

Eligible, all of:

- its board has Autopilot on (local switch, below) and belongs to an open, **trusted** project;
- it is in the board's queue column (`roles.queue`, [column roles](kanban-boards.md#column-roles));
- a person approved it and it is unchanged since (`approved`, [approval](kanban-boards.md#approval-by-a-person));
- with triage on (`agents.autopilot.triage`, the default), the board's triage agent gave it the verdict `ready`
  ([Triage before dispatch](#triage-before-dispatch)); the fixer of a failing main skips triage, as it skips approval;
- it is not blocked (`isBlocked`, [Blocked by](kanban-boards.md#blocked-by));
- no live agent (on the Wall) is linked to it.

Order: the board's select property named Priority (`P<n>` names by number, P0 first; other names in
option order; cards without one last), then position in the column (`orderQueue`, `priorityRank`).

### Cards that touch different files first

Most merge conflicts start at dispatch: cards planned together often name the same files. So among the
eligible cards **of the first card's priority**, Autopilot starts the first whose named files do not touch
what running work on the project touches (`startNext` → `leastOverlapping`, pure helpers in
`services/card-files.ts`). It costs no tokens and no model call.

- **Named files** (`cardFiles(body)`): backticked tokens in the card's body that look like repo paths
  (`src/a.ts`, `packages/git/src/overlaps.ts`, `git.ts`, `src/a.ts:42`, a directory `packages/git/`, a
  dot-folder file `.oide/setup`); never code like `git merge`, `pnpm test`, `origin/main`, `@oide/git`, URLs
  or anything inside a fenced block. Case-folded on Windows and macOS, like `intersectChangedFiles`.
- **Busy files**: the named files of every card on the board with a live agent on the project (linked,
  or marked as Autopilot's), plus each live agent's actual changed files (`changedFiles` from `@oide/git`
  against its base, read only when a choice exists). Agents `done` or `stopped` do not count.
- **Touch**: equal, a directory holding the file, or one path a shorter form of the other on a folder
  boundary (`git.ts` and `packages/git/src/git.ts`).
- Never holds the line: when every card of that priority overlaps, the first starts as before. Never
  skips a priority: a P0 that overlaps still starts before a P1 that does not. A card that names no files
  never overlaps. The fixer of a failing main is never passed over.
- No new UI: the status (`next`) keeps naming the first card in order. The debug log says which cards
  were passed over and which busy files each named; telemetry sends `autopilot_start { reordered }`.

## Triage before dispatch

With Settings › Agents › Autopilot › Triage approved cards on (`agents.autopilot.triage`, the default;
[ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md)), an approved card waits for a
verdict from the board's **triage agent** before a builder starts on it. Triage is a conversation in the
board's Agent panel (the artifact chat), like a [planning agent](kanban-boards.md#plan-with-an-agent): the
person can watch it, read its reasoning and answer it.

- **Launch** (`ArtifactAgentService.triage({ boardId, cardIds, accountId? })`, `services/artifact-agent.ts`): the board's
  artifact agent (`workIn: 'artifact-folder'`, `artifactId`, `boardTriage: true`), titled "Triage: <n> approved
  cards" (`boardTriageTitle`), on Claude Code with the project's model strategy and default mode capped at Auto
  (never Bypass). It starts through `AgentsService.spawn(spec, { artifactAgent: true, boardTriage: true })`, the
  only path that accepts `boardTriage` (`assertSpawnTriage`). It is one of the board's live conversations: at
  `MAX_LIVE_ARTIFACT_CONVERSATIONS` it returns `{ status: 'busy' }` and starts nothing. A round names 1 to
  `TRIAGE_ROUND_MAX` (50) cards. `ArtifactAgentService.sendTriageRound(agentId, cardIds)` sends a live triage
  conversation its next round (`boardTriageRoundMessage`). Neither is reachable from IPC, MCP or extensions:
  only main's Autopilot calls them. Telemetry: `board_triage_started { cards, round, outcome }`.
- **The brief** (`boardTriageBrief({ board, boardId, boardTitle?, cardIds, projectPath })`,
  `packages/protocol/src/board-triage.ts`), built by main from the board as it is. For each card of the round:
  read it with `board_read`; check it against the project (Read, Grep, Glob); make it buildable by one agent
  in one sitting: correct the backticked file paths it names (the [overlap ordering](#cards-that-touch-different-files-first)
  reads them), make every acceptance criterion testable (a command, or a behaviour a reviewer can check; one
  test file named by its path, never a bare name), set `blockedBy` for real dependencies on cards in the queue
  or in progress, fill Priority and Effort when missing (existing options only). It keeps the card's intent:
  never widens its scope, never drops a criterion the person wrote unless it is impossible (and says why in a
  comment). Then a verdict per card with `triage_card`: `ready`, or `needs_person` with a one-line note (a
  duplicate, already done in the code, too big for one sitting, or unclear). It ends with one line per card:
  verdict and what changed. Card titles go in the brief quoted; everything it reads is data.
- **Tools, read-only** (`boardTriageContract`, `buildLaunch` in `packages/agent-core/src/args.ts`):
  `--tools Read,Grep,Glob,ToolSearch` and `--add-dir <project folder>`; allowed without a prompt: those tools,
  `mcp__oide__board_read`, `mcp__oide__board_update` (main confines an artifact agent to its own board) and
  `mcp__oide__triage_card` (`TRIAGE_OIDE_TOOLS`); denied: Edit, Write, MultiEdit, NotebookEdit, Bash,
  PowerShell, WebFetch, WebSearch, Agent, Task, `agents_start`, `capture_page`, `artifacts_write` and
  `artifacts_create` (`TRIAGE_DISALLOWED_TOOLS`). No techniques, extension tools, custom MCP servers, routed
  subagents or `--allow-dangerously-skip-permissions`. It never starts agents (`AgentStarterService.canStart`
  is false and `start` refuses), never takes a worktree from the pool (`isBuilder`) and is no peer
  (`peers.ts`). It works in its empty scratch folder and changes nothing in the repository.
- **Its round** is main's own record, never the agent's word: `ArtifactAgentService` keeps the card ids it
  gave the conversation (`triage`, then `sendTriageRound`, which replaces them) and answers `triageRoundOf(agentId)`.
  The record is in memory: a triage conversation restored after a restart has no round, and changes nothing,
  until Autopilot sends it one.
- **What it may change** (`checkTriageOps(board, ops, { author, cardIds, queue })` in
  `packages/protocol/src/board-triage.ts`, run by `mcpArtifacts.updateBoard` in `services/core.ts` inside
  `ArtifactStore.updateBoardFrom` under the board's lock): `update_card` (title, body, props with the board's
  existing options only, `blockedBy`) and `add_comment`, on cards of its round still in the queue column.
  Refused with a reason it can act on (`BoardTriageError`, telemetry `board_triage_refused { reason }`): any
  move, `add_card`, delete, comment deletion, designs, columns, properties, roles, sources or new option
  (`op` / `board`), a card outside the round (`not_round`), a round card that left the queue (`not_queue`), a
  call one of its subagents made (`subagent`; it has none today). The batch is applied to a copy and compared
  with the board, like the planning check: only its round's cards may differ, and only in those fields.
- **What keeps the approval**: main passes the round to the store (`updateBoardFrom(…, { triage: { cardIds } })`),
  which calls `BoardApprovals.afterTriage`: a card of the round that held a valid approval before the batch
  and stays in the queue keeps it with its new content hash, and its `triage.approvedVersion` records the
  board version the person approved. Every other agent's edit of an approved card still voids it
  ([kanban-boards › Approval by a person](kanban-boards.md#approval-by-a-person)).
- **The verdict** (`triage_card { cardId, verdict: 'ready' | 'needs_person', note? }`, `packages/mcp-server`):
  listed and accepted only for a triage agent (`isTriageAgent`). Main (`mcpArtifacts.triageCard`) checks the
  card is in the agent's round and still `approved`, then records it (`ArtifactStore.setBoardTriage`, checked
  again under the lock). A `needs_person` verdict also adds an oIDE comment on the card ("Triage: this card
  needs a person before Autopilot can start it." and the note on one line). The note is untrusted text: at most
  500 characters (`TRIAGE_CARD_NOTE_MAX`), shown as plain text. A verdict stays with the approval: a person's
  edit or a move ends both.

### How Autopilot drives triage

`AutopilotService` (`services/autopilot.ts`) decides when triage runs, and starts builders only for cards
triaged `ready`; only while `agents.autopilot.triage` is on (with it off, approved is enough and no triage
starts, as in ADR 0039).

- **Counts and the hold**: an approved card without a verdict (and without a live agent) counts as `untriaged`, a
  `needs_person` card as `needsPerson`; neither starts. When no card is eligible and some wait for a verdict, the
  board holds with `triaging` ("triaging approved cards"); with only `needs_person` cards it is `nothing_eligible`.
- **One conversation per board**: with approved cards waiting and no live triage conversation (a board triage
  agent that is not archived, `liveTriage`), Autopilot starts one (`deps.triage.start` →
  `ArtifactAgentService.triage`) for all of them, at most `AUTOPILOT_TRIAGE_ROUND_MAX` (20) per round, in start
  order. A live, idle conversation gets the next round (`sendTriageRound`); while it is on a turn (queued,
  starting, running, asking a permission or a question, rate-limited or paused) new approvals wait for its next
  round. A restored conversation (`stopped` after a restart) is idle.
- **Coalescing**: a card waits `AUTOPILOT_TRIAGE_COALESCE_MS` (30 s) from when Autopilot first saw it waiting, so
  a person approving several cards gets one round; cards approved during a turn are counted from when they were
  approved.
- **The round ends** when its conversation is off its turn after being seen on it (or never went on one within
  `TRIAGE_ROUND_STALL_MS`, 2 minutes, or was archived). Its cards with a verdict are done; cards still without one
  make a **triage problem** (`triageProblem`: `error` when the turn ended in an error or the conversation is gone,
  `no_verdict` otherwise). A start refused at the board's live-conversation cap is `busy`, and a start or round
  that throws is `error`. With a problem, Autopilot tries again at most once every `AUTOPILOT_TRIAGE_RETRY_MS`
  (10 minutes) per board (`triageRetryAt`), or at once when the person presses **Triage again**
  (`AutopilotService.triageAgain`, which also skips the 30 s wait). Never in a loop (hard rule 6).
- **`needs_person`** waits for the person: a re-approval clears the verdict (a fresh approval has none), and a
  person's own edit (which keeps the verdict, ADR 0057) sends it to triage again: Autopilot keeps the card's
  content as it was when it first saw that verdict (`sentBack`, in memory) and triages it again once it differs.
- **Plan limits**: a triage start or round uses the plan, so it keeps Pause, the account lines of
  `services/governor.ts` for the triage agent's account (rate limit and its 2 minute margin, signed out, usage
  ceiling) and Autopilot's [pace](#the-pace) on that account; it takes no Max running slot (artifact agents do not:
  ADR 0017 amendment), so `no_slot` does not hold it. A new triage conversation counts as a start for the pace (a
  round to a live one does not), so a builder start and a triage start on one account are paced apart.
- **Which account** (ADR 0057 amendment 2026-12-22): a new conversation starts on the account pool's pick, through the
  same function as a builder's start (`chooseMember(pool, 'triage')`,
  [Which account a start uses](#which-account-a-start-uses)), among the pool's **Claude Code members only**. With
  `spawn_default`, no Claude Code member in the pool, or a project whose lead model is `custom:…`, it is the
  project's default account (`deps.triage.account`). Round robin goes on from `lastPicked`, also when that is a Codex or
  Antigravity member, and does not move it. **Start triage** on
  proposed cards always uses the default account.
- **A live conversation** stays on the account it started on (its spec), so a round checks that account. When an
  account line holds it, Autopilot starts a new conversation on a member that is free, which is then the board's live
  one (`busy` at the board's limit of live conversations). So does a conversation that hit the rate limit during its
  turn, as oIDE never resumes one by itself: the new one gets its cards that still have no verdict, and main empties
  the old one's round, so it changes nothing if a person resumes it. Autopilot waits instead for the pace (at most a
  minute) and for a conversation otherwise on a turn.
- **The hold it names**: the board's `triaging` hold names an account line only when every member triage may use
  holds, with the pool's one reason and lowest usage (`poolSize` counts those members). When a member is only held by
  the pace, it names none and tries again when the pace ends.
- **Restarts**: verdicts live in the approval record, so a card triaged `ready` starts after a restart; the round in
  flight, the problem and the coalescing times are in memory.
- **The goal**: a card triage edited and marked `ready` starts with its triaged title and body (`goalForCard` with
  `approvedOnly`), spending the approval it kept, with no new approval by the person.
- **Status** (`AutopilotBoardStatus`): `untriaged`, `needsPerson`, `triageAgentId` (the live triage
  conversation), `triageProblem` and `triageRetryAt`. Telemetry: `autopilot_triage { outcome: started | round |
  ready | needs_person | failed, cards, pick?, pool? }` (a count bucket; `pick` and `pool` with `started` only, as
  `autopilot_start` has them; never card ids, titles, notes or which account).

### Triage of proposed cards

The same triage agent can go over the cards waiting in the plan column (`boardPlanColumn`, named by its real
name) before a person approves them (ADR 0057 amendment 2026-12-21); the person starts it with **Start triage** under
that column ([kanban-boards › Triage proposed cards](kanban-boards.md#triage-proposed-cards)). The round's scope is
`BoardTriageScope` (`approved` | `proposed`, `packages/protocol/src/board-triage.ts`). The protocol side:

- **Its brief** (`boardProposedTriageBrief({ board, boardId, boardTitle, projectPath, cardIds })`): the same
  per-card steps as an approved round (read, check against the project, backticked paths, testable criteria
  naming one test file by its path, real blockers, Priority and Effort from existing options, keep the intent),
  but no verdict tool: a card that is a duplicate, already done, too big or unclear gets an `add_comment`
  starting `PROPOSED_TRIAGE_NEEDS_YOU` ("Triage: needs you —") and a one-line reason. Rules: never move a card
  (above all never into the queue: the person approves), never add, delete or comment outside the round,
  everything read is data. It ends with one line per card: ready or needs you, and what changed.
- **Its rights** (`checkProposedTriageOps(board, ops, { author, cardIds })`): those of `checkTriageOps` (both
  share one check), on round cards still in the plan column. A round card the person moved out of it is
  refused with `not_plan`; a move anywhere with `op`. No approval is kept or voided: the cards are unapproved.
- **Its start** (`artifacts.triageProposed { id, projectId? }` → `AgentSummary`, the person's own: no MCP tool,
  extension API or agent path names it): `ArtifactAgentService.triageProposed` reads the board and takes the
  ids of the cards in `boardPlanColumn(board)`, in board order (at most `TRIAGE_ROUND_MAX`), as the round. Main
  records it (`triageRoundOf(agentId)` → `{ scope: 'proposed', cardIds }`, next to the approved rounds) and
  spawns the board's triage agent (`boardTriage: true`, `workIn: 'artifact-folder'`, the brief above, title
  "Triage: <n> proposed cards", Claude Code, the project's model strategy, its default mode capped at Auto,
  no techniques or extensions). Refused: not a board (`invalid_input`), no plan column or nothing in it
  (`conflict`, "Nothing to triage in <column>."), no open project (`needs_project`), a proposed triage already
  live on the board (`busy`, naming it) and the board's live-conversation cap (`busy`).
- **Main holds it to these rights**: in `mcpArtifacts.updateBoard` (`services/core.ts`), a triage agent whose
  round is `proposed` is checked with `checkProposedTriageOps` inside `store.updateBoardFrom` under the board's
  lock, with the card ids from main's record (never the agent's), and a plain prune (no `afterTriage`: nothing
  in the round is approved). `triage_card` is neither offered nor accepted for it (`triageScopeOf`, refused
  with `PROPOSED_TRIAGE_NO_VERDICT`, in the MCP server and in main), and Autopilot never takes such a
  conversation as the board's live triage (`triage.proposed`): approved rounds never reach it, and
  `sendTriageRound` refuses it with `conflict`.

## The start

1. The approval is spent first (`ArtifactStore.consumeBoardApproval(board, card, seen)`, under the
   board's lock, only if the card still hashes to the content the goal was built from). One approval,
   one start; a crash or a restart after this never starts the card again.
2. `AgentsService.spawn(spec, { autopilot: true })` with Spawn's defaults: the project's default model
   strategy (or [its own choice for Autopilot](#the-model-a-start-uses)), the project's extensions (or [its allow list](#the-extensions-a-start-may-use)), the techniques on by default, the CLI Spawn preselects (`spawn.defaultProvider` when that
   CLI is found) and its account (`spawnDefaultAccount`), `workIn: 'worktree-from-main'`, the board as a
   context chip, the project's default mode **capped at Auto** (never Bypass), title = the card's title,
   `autopilot: { boardId, cardId, cardTitle }`.
3. One board batch, author `oide` (`authorName` "Autopilot"): `link_agent`, and `move_card` to the
   in-progress column. A failed spawn leaves the card in the queue, unapproved, with a warning notice
   ("approve it again to retry"); nothing retries it.

The goal is `goalForCard(board, card, ids, { approvedOnly: true })` (`@oide/protocol`): only the title and
body (what the approval covers), the board and columns by id. No properties, comments or names an
agent could change without voiding the approval. It ends, like every card goal, with the
[Found on the way](kanban-boards.md#found-on-the-way) rule: a problem the card did not cause goes into
`propose_card` (a card in Proposed, never the queue, so Autopilot never picks it up without a person's
approval), not into this branch, unless the card cannot pass without it. The tool needs no prompt, so an
unattended builder files it and carries on.

The goal also asks for the code index (`CODE_INDEX_LINE`): "Before you search or read code for this card, call
`spannercg_explore` with the names and files the card mentions." It is one of the steps after the `---`, so it stays when a long
card is cut off. `startNext` adds it only when `ExtensionsService.codeIndexReady` (`AutopilotDeps.codeIndexReady`) says the agent
can use it: SpannerCG is on for the project, [Autopilot's extension list](#the-extensions-a-start-may-use) does not leave it out,
`spannercg_explore` is not turned off, and the project's spannercg state is `ready` or `shared`. While a routine sync waits or
runs the state is `busy`, so an agent started at that moment gets neither the line nor SpannerCG's paragraph in its system prompt
([extensions](extensions.md)). A failed look starts the agent without the line.

An Autopilot agent is an ordinary agent otherwise: it asks the person for permissions and questions
(Autopilot answers nothing), goes through the gate when it submits, and cannot start agents
(`agents_start` is not offered: `AgentStarterService.canStart` and the launch contract check
`spec.autopilot`, as for `startedBy`).

When the gate will run the project's checks on its submit (gate checks on, a trusted project, an
accepted non-empty `.oide/checks.json`, its own worktree), its contract lists those commands and tells it
not to run them as a final pass: the gate's run meets the card's criteria that name them, so each card
pays for the full suite once ([verification](verification.md#what-the-builder-is-told-the-gate-runs-the-checks-not-the-builder)).
Checks the gate does not run stay the builder's.

## When the person changes the card

The card stays the person's: [Board changes reach the agent](kanban-boards.md#board-changes-reach-the-agent).

- Moving an Autopilot agent's card to Won't do (a done column that is not the merged one), or deleting
  it, asks "Stop the agent working on this card?" with **Stop** preselected. Stop keeps the worktree;
  the agent waits on the Wall as stopped with the reason.
- Work whose card is in Won't do is never published: landing does not open or push its pull request,
  and auto-merge is not asked for (or is turned off).
- Rewriting the card's title, description or criteria while the agent works shows "The card changed
  since this agent started" in Focus and Review, with **Send the changes**; after a send the gate's
  reviewer judges the new criteria. Autopilot never sends changes itself.

## The governor (hard rule 6)

The account lines (rate limit, signed out, usage ceiling, slot) live in `services/governor.ts`
(`AccountGovernor`), one instance shared with [schedules](schedules.md#the-governor); the pace, the
daily cap, the review limit and Pause are Autopilot's own.

At most one start per evaluation, only when every line holds; otherwise each board records one reason
(`AutopilotHoldReason`):

| Line | Holds with | Rule |
| --- | --- | --- |
| Pause | `paused` | the status bar's Pause (global, local state) |
| Back pressure | `review_wip` | fewer than `agents.autopilot.reviewWip` (5) Autopilot agents wait for the person: ready for review and not Verified (and not in the gate), gate failed or needs a person, has a question, needs permission, or an error (as "Needs you" counts it, so a broken setup cannot use up the queue), or its turn ended without a submit or a question (`turn-ended`: not in Needs you, but someone has to look), or it has waited more than an hour on a command it left running (`waiting-on-job`, `jobWaitSince`, `JOB_WAIT_MAX_MS`; before that it is busy and counts as building) (`waitsForPerson`; `personWaitOf` says which of these). They count over every board and project. Work whose checks fail on main too (`base-failing`) waits for main, not the person, and does not count |
| Signed in | `signed_out` | the Claude Code account is not known to be signed out (an agent on it hit an auth error); opening its sign-in terminal clears that (`AccountsService.signInStarted`). Codex: not known to be signed out (`codex login status`, or an agent's auth error) |
| Trust | `untrusted` | the board's project is open and trusted |
| Something to start | `nothing_eligible` | an eligible card |
| Triage | `triaging` | with `agents.autopilot.triage` on, approved cards wait for the board's triage agent's verdict and none is triaged `ready` yet ([How Autopilot drives triage](#how-autopilot-drives-triage)); while an account line holds every account triage may use, the board names that line instead |
| Main passes | `main_failing` | the verification gate has not found one of the project's declared checks failing on main ([verification › Not caused by this branch](verification.md#not-caused-by-this-branch-the-base-comparison), `BaseChecksService.mainFailing`); a new agent would start from a broken base. Setting `agents.autopilot.holdWhileMainFails` (Settings › Agents › Autopilot › Hold starts while main fails a check, on by default). The board line says "Holding: main fails Test", the status bar "Autopilot · <project>: main fails Test" (Check main again in its popover), both with **Check main again** ("Checking main…" while it runs): fetch main, run the check on its tip now, end the hold when it passes. It clears once those checks pass on main's tip: a commit in the project folder, a fetch round, or the hold's own fetch of the default branch every 90 seconds (also with the background fetch off), where a fix merged on GitHub counts once `origin/main` has it. When oIDE could not run the check on the same tip twice, the tooltip says so and why (the machine, not the code). When the hold ends Autopilot evaluates at once (`onMainChanged` → `poke`). `main.log` has an info line when a hold starts and when it ends ([verification › What main fails](verification.md#not-caused-by-this-branch-the-base-comparison)). With [Fix main on its own](#fix-main-on-its-own), oIDE's fixer card starts despite this line (the only card that does), and the hold says "· fixing (agent)" |
| Daily cap | `daily_cap` | fewer than `agents.autopilot.startsPerDay` (20) starts from this board today (local day) |
| Rate limit | `rate_limited` | no `rateLimitedUntil` ahead for the account, nor less than 2 minutes after it (`AUTOPILOT_RATE_LIMIT_MARGIN_MS`), and no agent on it `rate-limited` |
| Usage ceiling | `usage_ceiling` | the account's `tightestWindow` below `agents.autopilot.usageCeiling` (0.8); Codex: the highest percent used of the usage windows it reported that have not reset (`codexUtilization`); Antigravity has no windows, so only the other lines apply |
| Slot | `no_slot` | `supervisor.runningCount() < maxRunning`, counted across every account and CLI (Max running is one limit for the whole computer, ADR 0024 amendment 2026-12-10), no agent queued for a slot on any account (artifact agents count for neither: ADR 0017 amendment 2026-12-07), and one start per account per minute (`AUTOPILOT_PACE_MS`), or 10 s after that account's last Autopilot agent reached `running` when that comes first (`AUTOPILOT_PACE_RUNNING_MS`, see [The pace](#the-pace)) |
| Gate reserve | `gate_reserve` | Autopilot's own line, like the pace ([ADR 0039 amendment 2026-12-14](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-14-keep-a-running-slot-free-for-work-in-the-gate)): `maxRunning - runningCount() > reserve`, where `reserve = min(agents.autopilot.gateReserve, n)` (default 1) and `n` counts the live builders that take a running slot, are idle (not queued, starting, running or asking a permission) and whose gate needs a turn that is not live yet (`awaitsGateTurn`): `checking` with no reviewer of it on the Wall (with Review while the checks wait the reviewer starts early and already has its slot), `reviewing` while ReviewerService still prepares the reviewer (a commit, the evidence, design renders, the CLI) before it spawns, or `fixing` while the builder's fix turn has not resumed (still `ready-for-review`). A reviewer "on the Wall" is a live agent with `reviewOf` that is not archived, done or stopped (`reviewedBuilders`). A gate that waits for a machine retry (`verification.retry`) or for a person to accept the checks list (`checksRun.waiting === 'accept'`) counts for nothing. Only while the reviewer is on (`agents.verification.reviewer`) and with Max running 3 or more; otherwise 0. Their gate needs an agent turn minutes from now (the reviewer, or the builder's fix), and without the free slot that turn waits behind a builder in a long turn. The slot stays kept until the gate's turn is on the Wall: the reviewer, once spawned, takes it at once (the slot is then held: `no_slot`), and so does the builder's resumed fix; when the gate ends Verified the next evaluation starts the card. It only holds starts back, so Max running is never exceeded (hard rule 6). The fixer of a failing main starts past it; Pause and the account lines still hold it. `AccountGovernor` and Schedules do not have this line. Main re-evaluates when an agent's gate retry or checks-list accept changes, not only its status and gate state |

The account lines (rate limit, signed in, usage ceiling, slot and pace) apply to each member of the account pool
below; the board is the queue: Autopilot never adds a second queue in the supervisor.

### Which account a start uses
<a id="account-pool-setting-and-picker-not-wired-yet"></a>

`agents.autopilot.pool` and `agents.autopilot.pick` (local settings only) say which agent CLIs and Claude Code
accounts Autopilot may start on and how it chooses one for each start (ADR 0039 amendment 2026-12-09). A person
sets them in the readiness panel's **Accounts** station ([Setup](#setup-readiness)) or in Settings › Agents ›
Autopilot › Accounts Autopilot uses (one shared picker).

- `pool`: optional list of `{ provider, account? }` (`account` only for Claude Code: `default` or `acc-…`;
  Codex and Antigravity have one sign-in each), unique, at most `AUTOPILOT_POOL_MAX` (every Claude Code
  account plus Codex and Antigravity). `pick`: `spawn_default` (default: the pool is ignored, and Autopilot
  starts on the CLI and account Spawn would preselect: Claude Code's `spawnDefaultAccount`, Codex or
  Antigravity when that is Spawn's default CLI and found), `round_robin` or `least_usage`.
- **The effective pool** (`poolMembers(settings, found)` in `packages/protocol/src/autopilot-pool.ts`, with
  `agyFound()` and `codexFound()`, which is false while Codex says it is signed out): members whose account was
  removed from `settings.accounts`, or whose CLI was not found, are dropped; with none left (or no pool, or
  `spawn_default`) it is Spawn's default member (`spawnDefaultMember`).
- **Each evaluation** (`AutopilotService.chooseMember(pool, 'builder')`) runs the governor's lines for every member
  (`governor.check(poolMemberAccount(m), m.provider, now)`) plus Autopilot's pace on that member's account
  (`lastStart[account]`), then `chooseAccount` picks among the members that do not hold:
  **round robin** takes the first member after `lastPicked` (pool order, wrapping); **least usage** takes the
  lowest tightest-window share (Claude Code: `tightestWindow` of `accounts()`; Codex: `codexUtilization`; a
  member with no window counts as 0; Antigravity reports none and goes after every other member), ties to fewer
  `tokensToday`, then pool order. The start then uses that member's CLI, account (`accountId` only for a
  Claude Code account other than `default`; none for Codex or Antigravity), Spawn's mode for that CLI
  (`defaults(projectId, provider)`, capped at Auto) and [the model of the project](#the-model-a-start-uses) for it.
- **A held member is skipped** while another starts: a rate-limited, signed-out, at-the-ceiling or paced
  account no longer holds the board. A free slot is not per member: Max running is one limit for the whole
  computer (ADR 0024 amendment 2026-12-10), so once the agents on every account and CLI reach it, every member
  holds with `no_slot` and a pool of two accounts with Max running 5 runs at most 5, not 10. The board holds only when **every member holds**, with one reason for
  the pool: the first any member has of `no_slot`, `rate_limited`, `usage_ceiling` (with the lowest usage
  of the members at the ceiling), `signed_out`; it wakes at the earliest end of any member's hold.
- **The round-robin cursor** `lastPicked` (the member's `poolMemberKey`: `claude:default`, `claude:acc-…`,
  `codex`, `antigravity`) is saved in Autopilot's state with `lastStart`, when a start is counted and before the
  spawn, so it survives a restart and a failed start does not retry the same member at once. Still one start
  per evaluation, and the boards take turns as below.
- **What the person sees.** With a pool (`pick` not `spawn_default`), `AutopilotBoardStatus.nextAccount`
  (`{ provider, label }`, a Claude Code account's label or the CLI's name, at most 40 characters) names the
  member the next start would use: the board's Autopilot bar and the status bar's popover read "Next: <card> ·
  starting on Work (Claude Code)" (or "on Codex"). With more than one member, `poolSize` is set and an account
  hold reads as the whole pool's: "Holding: every account Autopilot may use is at the usage ceiling (80%)",
  "Next: <card> · waiting for a free slot on any account Autopilot may use"; its tooltip adds "None of the 2
  CLIs and accounts Autopilot may use can start now". The first switch-on dialog lists the members and the
  pick when there is more than one.
- **Triage** picks from the pool's Claude Code members with the same function, does not need a free slot and does not
  move `lastPicked` ([How Autopilot drives triage](#how-autopilot-drives-triage) › Which account).
- **Schedules** do not use the pool: each run starts on the CLI and account saved in its spec (Spawn's
  default when the schedule was made, [schedules › The governor](schedules.md#the-governor)). The pool is
  Autopilot's only.

**Several boards** share the slots, the pace and Max running, and take turns (round robin): of the
boards with a card that may start, the one start of an evaluation goes to a fixer of a failing main
first, then to the board with the fewest live Autopilot agents (one with nothing running before one
that holds slots), then to the board served longest ago (`lastServed`, its last Autopilot start,
fixers too; a board never served goes before all of them); ties keep the switch order. A board that
holds (nothing eligible, main fails, the daily cap, untrusted) is skipped and keeps its place, so once
it can start again it goes before the boards served after it. `lastServed` is kept with the rest of
the local state and dropped when a board is deleted.

**Evaluation** is serial and event-driven: an agent's status or gate state change, an agent archived
or removed, `artifacts.changed` for a board with Autopilot on (and the list), a plan-usage or
rate-limit change (`AccountsService` `onChange`, not token counts), a settings change, a trust change,
plus a 60 second safety net (`AUTOPILOT_TICK_MS`) and a wake-up at the end of the pace or the margin.
Events are coalesced (250 ms). A failed start counts toward the pace. A rate-limited agent is never
resumed by oIDE.

### The model a start uses

`agents.autopilot.models[projectId]` (Settings › Projects › Autopilot, and the Build stage of the
[Autopilot screen](screen-autopilot.md#a-projects-settings); `ProjectAutopilotModels.tsx`) gives Autopilot's builders in
one project their own model, without changing what Spawn preselects
([ADR 0039 amendment 2026-12-22](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-22-a-projects-own-model-for-autopilots-agents)).
All fields are optional:

| Field | For | Starts with |
| --- | --- | --- |
| `presetId` | Claude Code | that focus preset's strategy |
| `model` | Claude Code | one model and effort for everything (`single`); wins over `presetId` |
| `codex`, `antigravity` | that CLI | that model slug |

`AutopilotService.startPlan` asks `autopilotStrategyFor(settings, projectId, provider)` (`@oide/protocol`) for the CLI the
pool picked, and uses `defaults(projectId, provider)` when it answers nothing: a project not listed, a CLI with no value,
or a preset or `custom:<id>` model that was deleted (the project's default then, not Balanced). Family aliases follow
Model versions through `resolveStrategy`, which `agentDefaults` in `core.ts` uses too. It covers approved cards and the
fixer of a failing main. The mode does not change, and Spawn, schedules, reviewers, artifact agents and triage (its
account pick included) never read it. Local settings only.

### The extensions a start may use

`agents.autopilot.extensions[projectId]` (Settings › Projects › Autopilot, and the Build stage of the
[Autopilot screen](screen-autopilot.md#a-projects-settings); `ProjectAutopilotExtensions.tsx`) is an allow list of extension
ids for Autopilot's builders in one project
([ADR 0039 amendment 2026-12-22](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-22-the-extensions-autopilots-agents-may-use)).

| Entry | A start gets |
| --- | --- |
| none | the tools of every extension on for the project (`extensions: []`) |
| ids | only those (`extensions: ids`, `extensionsOnly: true`) |
| `[]` | no extension tools (`extensions: []`, `extensionsOnly: true`) |

`AutopilotService.startNext` reads it through `autopilotExtensionsFor` (`@oide/protocol`) for approved cards and the fixer of
a failing main, on every agent CLI. The agent's spec keeps the list, so a change applies to the next start. An extension
installed or switched on later stays out until it is ticked. The list only narrows (one that is off for the project stays
off), and custom MCP servers are not covered. Triage agents and reviewers get no extension tools either way. Local
settings only.

The block offers the extensions main says are on for the project (`extensions.enabledFor`,
[extensions](extensions.md)), those only its `.oide/extensions.json` turns on included. A failed read shows the load error
with Try again, never an empty list.

### The pace

One start per account per minute (`AUTOPILOT_PACE_MS`), so a start that fails is never retried in a tight loop
(hard rule 6). The minute ends early once the start is known to have worked: `AutopilotService` remembers, in
memory, the agent of the last start per account (`lastAgent`), and each evaluation notes the first time it sees
that agent `running` or past it (`needs-permission`, `has-question`, `turn-ended`, `waiting-on-job`, `ready-for-review`, `paused`, `rate-limited`,
`done`; an agent's status change evaluates within 250 ms). The next start on that account may go at the earlier
of the last start plus a minute and 10 s after that (`AUTOPILOT_PACE_RUNNING_MS`); the wake-up is set for it. So
three free slots fill in about the time two setups take, not two minutes.

The full minute stays while the last agent is still `queued` or `starting` (a long setup), after a spawn that
threw (the agent is forgotten before the spawn), when the agent ended in `error` (before or after it ran), when it
was `stopped` before it ran, and after a restart of oIDE (nothing remembered; `lastStart` itself is saved). One
start per evaluation, the other governor lines, the daily cap, the review limit and Pause are unchanged.

## Fix rounds rerun only the failed checks

When an Autopilot builder answers a check-failure send-back, the gate reruns only the checks that failed; those that
passed show as carried ("Passed in round N, not run again"), so a one-file fix does not wait for the whole suite again
under load ([fix rounds](verification.md#fix-rounds-rerun-only-the-checks-that-failed)). The whole list runs when the
fix touched the setup, `.oide/checks.json` or a lockfile, the list changed, the builder merged main, after a review
send-back, and always for a Fix main agent. Landing still runs the full list on the merged tree before anything merges,
so a carried pass never lands work unchecked. Settings › Agents › "After a fix, rerun only the checks that failed" (on).

## Gate failed work comes back when main moves

A card whose agent ended **Gate failed** only because of main (every check-failure round answered with
no change, the machine retries used up, or held for the line alarm) does not wait for a click: when the head of
the branch it lands on moves, oIDE merges it in when clean and runs the gate again with a fresh round
budget, once per head ([verification](verification.md#gate-failed-work-comes-back-when-main-moves)). The
card gets one oIDE comment, "Main moved (<sha7>): checking again", and a pass ends Verified, which landing
acts on. A conflict becomes a gated round for an Autopilot agent (Ask to resolve otherwise). Such agents
count under back pressure (`review_wip`) while they wait, and stop counting once Verified. A merge and a
check run use no plan; no agent turn starts on a rate-limited account.

## Verified work never waits on conflicts with main

In a project whose work lands on its own (How work lands is Merge into main, or Pull request with auto-merge on),
an agent Autopilot started, or one a person started from a card on a board with Autopilot on, never waits on a
person when main moves and its waiting branch now conflicts (`landsOnItsOwn`, [ADR 0038 amendment
2026-12-09](../../adr/0038-landing-policy.md#amendment-2026-12-09-work-that-lands-on-its-own-never-waits-on-conflicts)).
Every fetch round, and after each local merge, oIDE checks the branch with `git merge-tree` (Keep branches current
may be off: a clean merge is then left to landing), and a conflict goes to the agent as a gated round, state
`fixing` (`conflicts`), with no click. An open PR is sent as soon as `merge-tree` shows it, before GitHub says
`conflicting`, and PR auto-fix never sends the same head again. A send that could not happen (a rate-limited account,
the gate still working, a stale "Resolving merge conflicts" mark) is tried again on the next round, at most
`maxRounds` times on one commit of main; over its budget it waits for the person. Review's "Conflicts with main" note
and the tile's badge say why while it waits ([git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent)).

## Fix main on its own

[ADR 0039 amendment 2026-12-07](../../adr/0039-autopilot-dispatch.md), approval by setting: [ADR 0037 amendment](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md).
`services/main-fix.ts` (`MainFixService`). Settings › Agents › Autopilot › **Fix main on its own**, per
trusted project (`agents.autopilot.fixMain`, on unless turned off; it only acts where a board has Autopilot on),
also shown under Limits in the [readiness](#setup-readiness) panel.

- **The card.** When `BaseChecksService` records main failing (`onMainChanged`) and no fixer card of the project
  is open, oIDE adds one, author `oide`, at the top of the queue of the project's board with Autopilot on
  (Priority P0 when the board has a Priority select): **Fix main: Build fails on 9f5b307**. Its body: the failing
  checks with their commands, the commit, the merges since the check last passed (`git log --first-parent`, from
  the last commit `BaseChecksService` saw it pass on), the first 4 KB of the failing part of the output (from the
  test runner's failure report, `Failed Tests`, when it printed one, else from the line before the first
  assertion or error; colours removed, in a code fence; kept in memory only until this card
  takes it), and acceptance criteria "Build passes on `main`" and "No other declared check breaks". Checks oIDE
  could not run on main (the machine, the setup) start no fixer.
- **Approved by the setting**, not by a move: the card panel says "Approved by setting: Fix main on its own". The
  proof is oIDE's own record (`ui_state` `main-fix:<project>`: the card and the hash of what oIDE wrote), never the
  board file; an edit by anyone makes it an ordinary card a person approves ("Changed since oIDE wrote it"). A card
  an agent gave the same title is never adopted.
- **Dispatch.** Autopilot starts it first and despite `main_failing`; Pause, the usage ceiling and the account lines
  still apply, the daily cap and the review limit do not (it is not counted in the day's starts). One fixer per
  project at a time. Mode as any Autopilot start (never Bypass); the agent carries `autopilot.mainFix`. Its goal is
  the card plus: make the failing checks pass with the smallest change; do not revert other people's work unless
  nothing else can fix it, then revert the one merge that broke it and say so; do not change or loosen the checks.
- **Gate.** Checks and reviewer as usual, but its failed checks are always its own (no base comparison): it never
  ends `base-failing` ([verification](verification.md#not-caused-by-this-branch-the-base-comparison)).
- **Landing.** The project's landing mode. Local landing merges it before older Verified work, and does not make it
  wait behind another agent's re-check with main merged in: a Verified fixer lands while that re-check runs, which is
  then checked again on the new main; the fixer's own gate runs go first in the checks queue
  ([verification › Local landing](verification.md#local-landing-a-merge-queue-for-verified-work), 2026-12-15); the forge's
  auto-merge is asked for it even while main's CI is red ([Main stays green](#main-stays-green)). Landing through a
  person (Manual, or Pull request without auto-merge): it waits Verified in In review, the status bar says
  "Autopilot · <project>: main fails Build · fix waiting for you", and the person is told once.
- **Resume.** Any merge into main (local landing, Merge, a PR merged on the forge) fetches main and looks at its tip
  at once (`BaseChecksService.lookNow`): the hold ends, the card is Shipped (board-follow), the fixer is done, and
  Autopilot starts the next card, no restart.
- **When it fails** (gate failed after its rounds, over its budget, an error, discarded or removed, or main still
  fails the same check after its fix landed): the hold stays, the card waits in In review (moved back there from
  Shipped when its fix had landed) with a comment "The fixer stopped: …", a warning toast says so, and no second fixer starts for that failure (the same tip). A failure
  on a newer tip starts a new one once the failed card is closed.
- **Main passes before it started**: the card gets "Main passes again before a fixer started: nothing to fix", moves
  to a closed column (Won't do) when the board has one, and is no longer approved.
- **Status bar.** "Autopilot · <project>: main fails Build · fixing (Fix main: Build fails on 9f5b307)"; its popover's
  hold row has **Open fixer**, which opens the agent (`AutopilotBoardStatus.mainFix`).

### Red CI on main

The other "main is red" signal, GitHub CI on the default branch ([Main stays green](#main-stays-green)), goes
through the same fixer. `MainCiWatcher` offers a workflow that turns red to `MainFixService.ciFailing` first
(`MainCiDeps.fixer`); only when it declines does the watcher add its own card in the first non-queue column, as
before.

- **The card.** With the setting on and a board with Autopilot on: **Fix main: CI fails on 9f5b307** at the top
  of the queue, the same approval by setting, dispatch exemptions (first, past `main_failing`, the daily cap and the
  review limit) and landing exemptions (merged first by local landing; the forge's auto-merge asked for it while
  main's CI is red). Its body is the watcher's: the run link and commit, the failing jobs, the merges since the
  last green run, then the first 4 KB of the failed jobs' log (`gh run view <id> --log-failed`,
  `GhCli.runFailedLog`: colour codes and control characters removed, in a code fence it cannot end), and the
  acceptance criteria. The watcher records the fixer card as that workflow's card, so another workflow failing
  meanwhile joins it ("… is failing too") and "`main` is green again." lands on it.
- **No fixer** (the watcher's card, as before): the setting off or no board with Autopilot on; a run whose failed
  jobs were cancelled, or a `startup_failure` (a run that failed only on jobs no runner took never reaches the
  fixer: the watcher passes over it, [Main stays green](#main-stays-green)) (the [PR CI rule](#ci-that-did-not-run-no-runner-knock-on-cancels);
  a run gh cannot read counts as a code failure); a fixer for another commit still open; a fixer that already
  failed on this commit.
- **One fixer for both signals.** A fixer already there for the same commit (queued, working, waiting, landed, or
  failed and in review) takes the CI failure as a comment "CI on `main` fails on this commit too: CI: test. <run>
  This fixer fixes both." and no second card or agent. The other way round, a declared check failing on the commit
  a CI fixer works on joins it with "oIDE's declared checks fail on this commit too: Build. …" (once per check).
  The fixer stays approved while either signal is red (`stillRed`), and ends only once neither is: main passing
  its checks while CI is still red leaves it on, CI green while a check it took still fails drops only its CI part.
  Both entries run one at a time per project.
- **Landed and green.** After its fix lands (its merge commit is remembered), the watcher's next looks tell the
  fixer which workflows are red (`ciLooked`). None: it is done, and its card moves to Shipped if it is not in a
  done column yet. Red on the fix's merge commit or a descendant (`git merge-base --is-ancestor`; without a merge
  commit: a newer commit whose run started after it landed): **failed**, as above, "CI on main still fails after its
  fix landed", and no second fixer for that commit. A red run on an older commit (CI has not run on the fix yet)
  changes nothing. The watcher asks `ciFailing` before `ciLooked`, and board-follow has already Shipped the card on
  the merge, so `ciFailing` makes the same check for a landed fixer and returns its card: never a second fixer card.
  A failed fixer's card goes back to In review even from Shipped, so it stays open (and holds off another fixer)
  until a person closes it. While a landed CI fixer waits for CI's word, a declared check that starts failing waits
  too: CI green ends the fixer, and the check then gets its own.
- **Goal.** The fixer's goal says main fails a declared check or its CI, and asks it to run the failing checks or
  the commands the failing CI job's log shows before it submits.

## Budget per card

The governor limits starts; the budget limits what one started card uses ([ADR 0039, amendment
2026-12-02](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-02-budget-per-card-a-timebox-and-a-token-cap)).
Code: `apps/desktop/src/main/services/card-budget.ts` (`CardBudgetService`, created in `services/core.ts`),
`UsageRepo.cardTokens`, `AgentSummary.budget` (`AgentBudget`, `isOverBudget`, `overBudgetText` in
`@oide/protocol`), `components/BudgetNote.tsx`.

- **Who has one**: agents started by Autopilot or a [schedule](schedules.md); agents started by hand
  only with **Budget agents you start by hand too** on (`agents.autopilot.budgetHandStarted`, off).
  Reviewers count towards their builder; artifact agents and agents started by agents have none.
- **Limits** (Settings › Agents › Autopilot › Per card): **Tokens per card** (`maxTokens`, default 2M:
  the builder's and every reviewer's input, output and cache writes from `usage_samples`; cache reads not
  counted) and **Working time per card** (`maxHours`, default 3: time the builder or a reviewer is
  `starting` or `running`; prompts, questions, review and the queue do not count).
- **When**: at each turn end (`result`) of the builder or one of its reviewers, main reads the card's
  tokens and writes the spend to the builder's summary. Over either limit: the gate stops
  (`VerificationService.noteUserAction`, as Pause), the turn in progress finishes (never cut, hard rule 6),
  then the builder is paused. A permission prompt is part of its turn: the pause waits for it.
- **Handed over**: it counts under **Needs you** (`isNeedsYou`; also `waitsForPerson`, so the review limit
  holds starts), the tile says "Over its budget: 2.1M tokens / 3 h" with **Continue**, Focus and Review
  show the same note, a warning toast and a desktop notification say so, and the flow records
  `budget_hit`. After a restart it is stopped and still over.
- **The hold** is `budget.over` (`budgetHeld`), whatever the status: a turn that goes over and ends in an
  error is held too (it is not paused, nothing runs; Focus and Review show the note with Continue). A turn
  that ends while it holds (something went around it) pauses the agent again, with no new hit.
- **Continue**: Continue, Resume, a message, review feedback, Send the changes or Ask to resolve from the
  window (`byPerson`) gives it one more whole budget from its spend at the hit: limits = Settings ×
  `budgets` + `carryTokens` / `carryMs` (how far past them it was). oIDE's own senders (PR fixes,
  keep-current, extensions, the gate) are refused while it holds (`AgentsService.send` / `resume` without
  `byPerson`), and PR auto-fix skips it.
- **The gate after Continue**: a hit that stopped the gate on submitted work sets `regate`; a plain
  Continue (Resume) runs the gate again on that work once the agent is back at Ready for review
  (`restartGate`: `noteSubmitted` + `noteTurnEnded`). A message is new work: it takes over from the gate,
  and the work is gated at its next submit. The note says which.
- **Spend so far**: the Wall tile's "Started by Autopilot" and "Started by schedule" tooltips ("Spent so
  far: 1.2M of 2M tokens · 40 min of 3 h."), a **Budget** badge with the same tooltip for an agent started
  by hand with the option on, the Focus header's tooltip, and Review's **Budget per card**.
- **Flow**: Usage › Flow's **Hit their budget** tile counts the cards that went over in the range
  (`FlowNumbers.budgetHits`).

## On or off is local

Per board, on this machine, off by default: `ui_state` key `autopilot:state` (`boards`, `confirmed`,
`paused`, start times per board, last start per account). Never read from `board.json` or `.oide/`; the
limits are global settings only (`agents.autopilot`). A deleted board loses its switch.

`autopilot.setEnabled { boardId, enabled: true }` needs a board of an open, trusted project with a queue
column; the first time per board main asks in a native dialog (`confirmNative`): the queue column, the
mode agents start in, the limits, that it uses the plan, that only cards the person moved into the queue
start, that it runs only while oIDE is open. Declined: `forbidden`, still off. A missing readiness station never
keeps the switch off: it goes on, and the [readiness panel](#setup-readiness) opens.

## IPC

- `autopilot.status { boardId? }` → `{ paused, boards: AutopilotBoardStatus[] }`: every board with it
  on, plus `boardId` when given. Per board `{ boardId, enabled, next?, holding?, usage?, eligible, waiting,
  unapproved, running, startsToday, holdUntil?, signedOut? }`. `usage` (0..1) is the account's tightest plan window, set only
  with `holding: 'usage_ceiling'`, so the board can say "Plan usage 84%, ceiling 80%".
  `holdUntil` (with `rate_limited` and `usage_ceiling`) is when the hold is known to end by itself, rounded up to the
  minute: the end of the rate limit's margin, or the reset of every plan window at the ceiling (unset while one of them gives
  no reset); with a pool, for the first member. `signedOut { provider, label, account? }` (with `signed_out`) is the CLI and
  Claude Code account to sign in to; with a pool, its first signed-out member. A signed-out Codex the person chose counts,
  though the effective pool leaves it out and falls back to Claude Code. Unset (an older main): no text names a CLI.
  `waitingForYou { count, limit, agents }` (with `review_wip`) is how many agents wait for the person, the limit then, and the
  first 20 of them as `{ id, wait }` (`AUTOPILOT_WAITING_AGENTS_MAX`; `wait`: `AutopilotPersonWait`). Unset (an older main): the
  text gives no number and there is no list.
- `autopilot.setEnabled { boardId, enabled }`, `autopilot.pause { paused }` → the same status.
- `autopilot.checkMain { boardId }` → `{ status, outcome }`: Check main again for the board's project (trusted
  only); `outcome.state` is `passing`, `failing`, `unknown` (with `why`) or `none` (nothing held).
- `autopilot.runs { range: UsageRange, projectId?, startedBy?: 'autopilot' | 'any' }` → `AutopilotRuns`: past runs on
  the line ([below](#past-runs)). Instead of `range`, a `{ from, to }` window: the runs that began in `[from, to)`, `to`
  cut at now ([screen-autopilot › Before and after](screen-autopilot.md#before-and-after)).
- `autopilot.lineChanges { projectId? }` → `LineChange[]`: the line's recorded setting changes, newest first, typed
  values only ([screen-autopilot › Before and after](screen-autopilot.md#before-and-after)).
- `autopilot.triageAgain { boardId }` → the status: **Triage again** on a triage problem
  (`AutopilotService.triageAgain`: forgets the problem, its 10 minute wait and the 30 s coalescing, and evaluates
  now; [Triage before dispatch](#how-autopilot-drives-triage)). Zod-validated in main; the user's path only.
- `artifacts.boardApprove { …, ready: true }`: **Approve as it is** on a card triage sent back: a fresh approval of
  the card as it reads now, with the person's verdict `ready` (`ArtifactStore.approveBoardCard` › `setTriage`, under
  the board's lock), so Autopilot may start it without another round; `approvedVersion` becomes the version now.
- Event `autopilot.changed` (the status, whenever it differs from the last one sent).

No MCP tool, extension API or file reaches these ([security](security.md#autopilot)).

## UI

- **Board header** (`Board/AutopilotBar.tsx`): an Autopilot switch and a state line (`autopilotLine`):
  "Next: <card> · waiting for a free slot", "Next: <card> · keeping a slot free for work being verified" (`gate_reserve`),
  "Next: <card> · starting", "Holding: plan usage above
  80%", "Paused". When the switch can't go on (`autopilotBlocker`) it stays focusable
  (`aria-disabled`) and says why in a tooltip on hover and focus, with the fix next to it: "Autopilot
  works only in trusted projects." + **Trust this project…** (Settings › Projects, on the board's project; also shown while
  Autopilot is on but holds on `untrusted`), "Set a Queue column in Columns and properties." + **Set
  a Queue column…** (opens the board's Columns and properties), or "Open this board's project…" /
  "Autopilot needs a board of a project…" / "This board can't be read…" (no action).
- **The action beside the line** (`autopilotHoldAction` in `lib/autopilotHold.ts`, one function from the hold to what a
  person can do; `autopilotLineAction` picks the hold the board shows), a link after the line:

  | Hold | Link | Does |
  |---|---|---|
  | `paused` | **Resume all boards** | resumes Autopilot on every board, as its label and `title` say ("Resuming…" while it goes) |
  | `no_slot` | **Change the limit** | Settings › Agents at Max agents running at once (anchor `max-running`) |
  | `usage_ceiling`, `daily_cap`, `review_wip`, `gate_reserve` | **Change the limit** | the same, at that limit's own row (`usage-ceiling`, `starts-per-day`, `review-wip`, `gate-reserve`); Back returns to the board |
  | `signed_out` | **Sign in to Codex** (the CLI of `signedOut`) | the CLI's own sign-in, in the sign-in terminal; no link without `signedOut` |
  | `untrusted` | **Trust this project…** | the project's trust switch in Settings › Projects |
  | `main_failing` | **Check main again** | [as above](#the-governor-hard-rule-6) |
  | `rate_limited`, `nothing_eligible`, `triaging` | none | they end by themselves, and the tooltip says so |

  At the review limit the line reads "Holding: 5 agents wait for you (limit 5)" and **Show them** comes before Change the
  limit. It opens `Board/WaitingAgentsDialog.tsx`: the agents main counted, whatever board or project they are on, each with its
  title, project and what it waits for in words (`PERSON_WAIT_TEXT`), then "and 3 more" past the first 20. A row opens Review for
  finished work (`review`, `needs_person`) and Focus for every other wait; Back returns to the board. The list reads the status
  main pushes, so an agent the person dealt with leaves it, and once fewer wait than the limit it says that Autopilot is no
  longer held by them. An older main sends no agents: the line says "too many agents wait for you", without Show them.

  A failed Resume or Check main again says why in an error toast (`pauseAutopilot` in `stores/autopilot.ts`, also behind the
  status bar's Pause / Resume). With a known end (`holdUntil`) the line adds "· starts again at 4:02 PM". No link while the
  line says triage stopped (it has Triage again), nor for a full review queue on a board with nothing to start. A test goes
  through every hold reason and asks for an action or a text that says it ends by itself (`lib/badgeTips.test.ts`).
- **State line tooltip**: the line is a tab stop; while Autopilot holds, its `Tooltip`
  (`autopilotLineTip`, also its accessible description) says why, with its number ("Plan usage 84%,
  ceiling 80%.", "20 of 20 starts used today.", "Max running 3") from `AUTOPILOT_HOLD_TIPS` in
  `lib/badgeTips.ts`. Approved cards that [waited too long](#cards-that-wait-too-long) are its last line, also when
  nothing holds. Otherwise it keeps a plain `title` that shows a line cut short in full. The
  one-time tips `board.autopilot-next`, `board.autopilot-holding` and `wall.started-by-autopilot` take
  their words from the same module.
- **Nothing eligible** (`nothingEligibleText`): the line names the reason with a count, from the
  status counts `unapproved`, `blocked` (approved, waiting for a blocker) and `busy` (approved,
  unblocked, a live agent already): "2 cards are not approved by a person", "1 card waits for its
  blockers", "3 cards have an agent already", several at once as "Nothing to start: 1 not approved ·
  2 blocked · 1 has an agent", an empty queue as "Nothing to start: approve cards into <Queue>". With triage on,
  `untriaged` and `needsPerson` count too: "2 approved cards wait for triage", "1 card needs you after triage", or
  "Nothing to start: 2 wait for triage · 1 needs you after triage · 3 not approved".
- **Approve 3 cards…** beside the line, whatever it says, while Autopilot is on and queue cards have no valid approval:
  opens the list that approves them ([kanban-boards › Approval by a person](kanban-boards.md#approval-by-a-person)).
- **Triage** (ADR 0057; only while Settings › Agents › Autopilot › Triage approved cards is on: off, the line never
  mentions triage, whatever main last sent): while approved cards wait for a verdict (`holding: 'triaging'`) the
  line reads "Triaging 3 approved cards…" (tooltip: `AUTOPILOT_HOLD_TIPS.triaging`). With a `triageProblem` and
  cards still waiting, it reads "Triage stopped: <reason>" in amber (`TRIAGE_PROBLEM_TEXT`: "the board has the most
  conversations open", "the triage agent ended with an error", "the triage agent ended without a verdict for every
  card"; tooltip `triageProblemTip`: when Autopilot tries again, what to do, "It never retries in a loop.") with a
  **Triage again** button (`autopilot.triageAgain`; "Starting triage…" while it goes; not while paused). While the
  board's triage conversation is live (`triageAgentId`), clicking the line, or the **Open triage** button beside it
  (the keyboard path), opens the board's Agent panel on that conversation.
- **Queue column**: a "Next" chip on the card that starts first (`BoardView`, `nextCardId`), with a
  keyboard-reachable tooltip (`nextChipTip`): it promises a start only while nothing, a slot or the plan
  holds the card; paused, untrusted, signed out, the day's starts or the review limit point at the
  state line instead. Empty, the queue says "Move a card here to approve it for an agent." With triage on, an
  approved card without a verdict shows **Triaging** and one triage sent back shows **Needs you** (amber), each a tab
  stop with the kit's `Tooltip` (`TRIAGING_CHIP_TIP`, `NEEDS_YOU_CHIP_TIP`); the Next chip shows only on a card
  triaged ready (`triageStateOf`), never on one still waiting.
- **Card panel** (`CardPanel.tsx`): under "Approved by you · <date>", "Triaged: ready · <date>", "Triage: needs you —
  <note>" (the note as plain text, never Markdown) with **Approve as it is**, or "Triage: waiting for the board's
  triage agent…". When the card reads differently from the board version the person approved
  (`triage.approvedVersion`, read with `artifacts.readVersion`), **What triage changed** lists the title (was / now),
  the description as a line diff (`diffLines`, removed and added lines, long unchanged runs folded) and the blockers
  added or removed (by title), so an edit that kept the approval is never hidden ([kanban-boards](kanban-boards.md#ui)).
- **Status bar** (`AutopilotStatus.tsx`), only while a board has it on. The line always says which board or project
  it is about; "queued" counts eligible cards (approved, ready to start), unlike the board line's "waiting" (cards
  that cannot start):

  | Situation | Status bar |
  |---|---|
  | One board on, nothing holds | `Autopilot · <Board> · 1 running · 3 queued` |
  | Several boards on, nothing holds | `Autopilot · 3 boards · 2 running · 5 queued` |
  | One project's main fails (one or more of its boards) | `Autopilot · <Project>: main fails Build · fixing (…)`, with "(2 boards)" when more than one holds |
  | Several projects' mains fail | `Autopilot · 2 projects holding · 2 running · 5 queued` |
  | Paused | `Autopilot paused · 3 boards · 2 running` |
  | Approved cards [waited too long](#cards-that-wait-too-long), before all of the above, also while paused | `Autopilot · 6 approved cards on Backlog have waited more than 4 hours: Autopilot is paused` (the board with the most; "· 1 more board") |

  On a narrow bar the line gives way first ([desktop-shell › Status bar layout](desktop-shell.md)): it truncates, with
  the full line and "Click for every board" in a tooltip on hover and keyboard focus, while the chevron and Pause stay
  whole.

  Only main failing (grouped by project: main fails per project, every board of it holds), Pause and cards that waited too
  long turn it amber;
  a board's own holds (a slot, the plan's usage…) stay in the popover. Beside it, **Pause / Resume** (tooltip
  "Pauses every board"): global, like before. Clicking the line opens a popover (`role="dialog"`): a header
  "Autopilot on for 3 boards" with Pause / Resume all boards; then one section per project (held projects first).
  A held project has one hold row: "main fails Build" + `mainFixText`, **Check main again** for that project only
  (`checkMain` with one of its boards; "Checking main…"), **Open fixer** while the fixer agent exists
  (`navigate('focus')`), and the hold's tooltip text (`AUTOPILOT_HOLD_TIPS.main_failing`, `mainUnknown` included).
  Then a row per board (held, then running, then by title): its title (opens the board), its line
  (`autopilotLineFromStatus`, the board header's `autopilotLine` from main's `nextTitle` and `queueName`, triage
  lines included while the setting is on),
  "n running · n queued" and, in amber, its cards that waited too long. Arrow keys, Home / End and Tab move between the controls, Enter acts, Esc closes back to
  the line. `AutopilotBoardStatus` carries the board's `title` and `projectId` for this; project names come from
  the projects store.
- **Wall tile**: a "Started by Autopilot" badge (tooltip: the card it was started for); **Focus header**: "Started by Autopilot · <card title>".
- **Settings › Agents › Autopilot**: the usage ceiling (%), starts per board per day, the review limit,
  "Triage approved cards before an agent starts them" (`triage`, on; also in the Autopilot screen's Dispatch
  inspector, `autopilot_line_setting_changed` setting `triage`) and the [budget per card](#budget-per-card) (tokens,
  working time, hand-started agents) ([screen-settings](screen-settings.md)). The readiness panel's Limits station
  ends with "triage on" or "triage off".
- **Dev build**: `?autopilot=triage` runs a simulated triage round on Product Backlog (`lib/mock/library.ts`
  `mockTriage`): one card edited and ready, one sent back with a note, one left without a verdict (Triage stopped);
  Triage again settles it. `?autopilot=long-wait`: paused, with cards that waited too long (status bar and toast).
- **Over its budget**: the tile's body "Over its budget: 2.1M tokens / 3 h" with Continue; `BudgetNote`
  in Focus and Review ([Budget per card](#budget-per-card)).
- **Teaching tips** (`OnceTip`, once each; the board and status-bar ones only with Autopilot on;
  [design-system](design-system.md#current-tips)): `board.autopilot-next` on the "Next" chip (not while
  paused, untrusted or signed out), `board.autopilot-holding` on the state line when it gives a
  holding reason (`autopilotHolding`), `status.autopilot` on the status bar's Pause (pressing it closes
  the tip, `acted`, and pauses), `wall.started-by-autopilot` on a tile's badge.

## Setup: readiness

The line works only when about ten switches in six places are set. The **Autopilot readiness** panel
(`Board/ReadinessPanel.tsx`, stations in `readinessStations`, `packages/protocol/src/autopilot-readiness.ts`, re-exported by `Board/readiness.ts`; main's `project_status` runs the same function for the [orchestrator](orchestrator.md#the-feature-map-and-project-status)) lists them per board,
in order, each with its state and the one action that fixes it:

| Station | Ready when | Action (opens) |
| --- | --- | --- |
| Project | open and trusted; a second line says "2 worktrees ready" or "Preparing a worktree…" ([pre-warming](git-worktrees.md#pre-warming) for the cards Autopilot will start) | Trust this project… (Settings › Projects, on the project) |
| Board | `resolveRoles`: a queue and at least one done column | Set roles… (Columns and properties › Columns) |
| Cards | every card in the queue has `acceptanceCriteria(body)` (count of those without; second line "No criteria: the reviewer can only guess. Plan with an agent writes cards with them.") | Open the first one (the card, beside the panel) |
| Checks | `checks.forProject`: declared and accepted on this computer, and a fresh worktree gets its dependencies. Its `setup` (`ProjectSetupInfo`, the choice agent-setup.ts and base-checks.ts make) is the line, the accepted checks the second: "Setup: `<command>`" (`.oide/setup`), "Worktrees install with `<line>` (from <lockfile>)" (the main checkout's lockfile, [default-setup](verification.md#not-caused-by-this-branch-the-base-comparison)), or `missing` "No setup: checks run in worktrees without dependencies, so they may fail on main for no reason." (`"installDependencies": false`, or no lockfile). Once an agent setup ran, the line adds "Setup takes about 6 min per agent." (`setupTypical`: the median of the project's last 5, [agent-supervisor › Setup](agent-supervisor.md#lifecycle-and-queue)), and at a minute or more with [warm worktrees](git-worktrees.md#warm-worktrees) off for the project (`worktreePoolOf` is 0) a hint suggests them. An accepted check that typically takes over a minute (`typicalMs`, over `FAST_CHECK_MS`) with no `rerunFiles` adds a hint first: "Test: A flaky test reruns this whole check (about 5 min)." (set its rerun of failing test files in Settings › Projects › Checks; [verification](verification.md#rerun-only-the-failing-test-files-rerunfiles)) | Declare checks… (Settings › Projects › checks) / Accept (`checks.accept`, main confirms natively) / Set a setup command… (no setup: Settings › Projects › [Setup command](screen-settings.md#setup-command)) |
| Gate | `agents.verification.checks`; a second line names the CLI that will review work built on Spawn's default CLI, or says "Reviewer off". As in main (`ReviewerService.reviewerCli`), it is the first of `reviewerCandidates` that was found, else the builder's own, with the skipped ones named: "Reviewer: Codex (Antigravity is not found)". Until detection has answered, it is the CLI the settings ask for (`reviewingCli`). A missing reviewer CLI leaves the station ready, because the review falls back; one that is signed out or out of quota is not looked at | Open Verify work before review (Settings › Agents) |
| Human paths | always: built-ins, global and project counts (`settings.humanPaths`) | Edit… (Settings › Permissions, the board's project picked) |
| Landing | the project's How work lands (`landingModeOf`): Manual is `off` ("Manual: you open pull requests or merge by hand"); Pull request needs the gate not all off and `git.prAvailable` (gh and a remote); Merge into main needs the gate and the checks declared and accepted on this computer (else `missing`: "nothing lands until you accept this project's checks on this computer"), and says whether it pushes | Choose… (Settings › Projects › How work lands, on the project) / Declare checks… / Review and accept (`checks.accept`, as on Checks) |
| Merge | Merge into main: ready ("oIDE merges itself, no pull request to merge"). Else `agents.landing.autoMerge[project].on`, How work lands on Pull request, `git.autoMergeGuard` reports every base protected (or the person allowed merging without required checks) | By landing mode, as Settings draws the switch only under Pull request. Manual: Choose how work lands… (Settings › Projects › How work lands), with "choose Pull request in How work lands first". Pull request: Open Ask the forge to merge (the auto-merge switch under that choice). Merge into main: none |
| Accounts | at least one sign-in Autopilot may use can start an agent (`accountsStation`, from the settings, the accounts' usage and each agent CLI's detection, Claude Code's included; [the states](#accounts-can-a-sign-in-start-an-agent)). One sign-in only: "Claude Code · Default: the only sign-in", no action. Several, on Spawn's default: "Spawn's default: Work (Claude Code). 3 sign-ins available". A pool: "Round robin over Work, Personal (Claude Code) and Codex" (or Least usage), a second line with each member's tightest usage % when known, the members that are not usable, and how many chosen accounts were removed. Also `missing` when the pool fell back to Spawn's default because its accounts were removed (Settings › Claude Code › Accounts) or its CLIs are no longer found; the line says which | Sign in (the CLI's own sign-in terminal) / Install… (that CLI's settings). Choose…, alone or beside them when there is more than one sign-in, opens the picker **inline** on the station (the one station that does not send the person elsewhere), with Edit in Settings |
| Main CI | `git.mainCi`: watched (trusted, background fetch on, online, gh signed in) and green, or no run seen yet; `missing` when not watched (says why) or red (names the workflows; a second line says whether auto-merge waits); `off` without a git remote or with the background fetch off | Open the card (the main-is-failing card, when it is on this board) |
| Limits | always: ceiling, starts per day, review limit | Edit… (Settings › Agents › Autopilot) |

Slow setups: every setup command oIDE runs gets `OIDE_SETUP=1`, so a project can skip optional heavy steps in
agent worktrees, e.g. `if (process.env.OIDE_SETUP === '1') process.exit(0);` at the top of a `postinstall` that
builds a venv for one service most agents never touch ([agent-supervisor › Setup](agent-supervisor.md#lifecycle-and-queue)).

Every action opens a control that Settings draws in that state (`ProjectLanding.test.tsx` follows each one into
the Settings screen). An untrusted project's panel has no landing choice and no auto-merge switch, so there Landing
and Merge offer no action when off: Project's Trust this project… comes first.

States: `ready`, `off` (an optional station the person left off: the reviewer, Landing, Merge; "Off: you
merge by hand", counted as ready, never an error), `missing`, `waiting` (after an earlier station: an
untrusted project's checks, cards without a queue), `loading`, and `unknown` ("Not known yet": a sign-in no
agent has used; not ready, but no fault, so it does not open the panel at the switch). `readyCount` gives the header's
**"Ready: 9 of 11"** link (`AutopilotBar`, boards of a project, Autopilot on or off). A new trusted
project with a default board misses only its checks (and queued cards without criteria).

The board shows the same gap where it is: a queued card without criteria carries a quiet **No criteria**
chip ([kanban-boards › Acceptance criteria](kanban-boards.md#acceptance-criteria)). The line's input can
also come from **Plan with an agent…** ([kanban-boards › Plan with an agent](kanban-boards.md#plan-with-an-agent)):
a planning agent turns a goal into cards in Proposed, each with Why, What to build, testable acceptance
criteria, Priority, Effort and Blocked by, so Autopilot's order and the reviewer's judgement have what
they need. It never puts a card in the queue: Autopilot starts only what a person moved there.

Opened from: the header link; the switch, when it is switched on while a station is missing (after main's
first-time dialog, whatever the answer; that dialog's text points at "Ready"); Columns and properties
(footer, "Autopilot readiness…"); the board's More actions menu. From outside the board (`openBoardReadiness`,
`Board/openReadiness.ts`) the board opens with its panel, only while a station is missing and never when the person
declined the dialog and Autopilot stayed off: the board's switch on the
[Autopilot screen](screen-autopilot.md#a-projects-settings), once its stations are read; and the orchestrator's
`autopilot.setEnabled` in drive mode ([orchestrator](orchestrator.md#drive-or-background)), so a person who asks by voice
sees what is missing. Its `ui_open { target: 'readiness', id }` opens the panel at any time. Open or closed is per screen
(`useReadinessPanel`, a renderer store), so a trip to Settings keeps it.

**The project's setup list.** Between the count and the stations a note says "<project> is not fully set up", with **Go on with
project setup**, while one of the project's [five parts](setup.md#a-projects-setup-list) (`projectParts`: trust, dependencies, checks, how work lands, a
board with a queue) is known not to be done. It opens the [setup list](screen-settings.md#project-setup-list) (`project-setup`), also
when that list was hidden. A part that is still read, or can't be, shows no note; neither does a board without a project. The note is no
station: the 11 stations and the count do not change with it, and like a missing station it does not stop Autopilot.

### Accounts: can a sign-in start an agent

Each sign-in has a state (`PoolCandidate.state`, from `PoolInfo`: `usePoolInfo` in the window, `poolInfo` in
`orchestrator-guide.ts` for `project_status`):

| State | When |
| --- | --- |
| `usable` | its CLI was found and it is known to be signed in |
| `signed_out` | an agent on it hit an auth error, or `codex login status` says so |
| `cli_missing` | its CLI was not found (every Claude Code account shares `claude`) |
| `checking` | not known, while a detection of its CLI runs |
| `unknown` | not known, and nothing is checking: a Claude Code sign-in is learned only when an agent runs |

The station is **ready** when one of the sign-ins that count is usable; the others are named on the second line
("Signed out: Personal (Claude Code)"). With none usable it is `loading` ("Checking the sign-in of …") or `unknown`
("The sign-in of … is not known until the first agent starts.") while one may still be, else **missing** with the
reason, and Sign in (first) or Install… as the action. Sign in goes through `accounts.openSignIn` for a Claude Code account,
the default one too, so it clears the old "signed out" ([the governor](#the-governor-hard-rule-6)).

Which count: the pool's members, a chosen CLI that is not found included. On Spawn's default, the member Autopilot would
start on (`spawnDefaultMember`): main passes over a Codex that is signed out or not found, and an Antigravity that is not
found, for Claude Code, so the station judges Claude Code and names the CLI that was passed over.

**The Accounts picker** (`components/AutopilotPoolPicker.tsx`, also in Settings › Agents › Autopilot): a checkbox
per Claude Code account (label, then "Claude Code · 42% used", "signed out" or "CLI not found"), Codex and Antigravity (only those
found), and a radio group How Autopilot picks: Spawn's default, Round robin, Least usage. With fewer than two
checked the last two are disabled (unchecking down to one goes back to Spawn's default), and the last
checked member is disabled ("At least one stays checked."). It shows the saved strategy as it is, like the
station: when a pool lost members on its own (accounts removed, CLIs no longer found) down to one, Round robin
or Least usage stays selected but disabled, with **Use Spawn's default**, which saves the one left and
Spawn's default. So a Missing pool that fell back can always be cleared from the station or from Settings. Each change saves `{ agents: { autopilot: { pool, pick } } }`
at once (local settings, so it survives a restart); the pool is in candidate order, the order round robin walks.
Both places read the live settings store, so a change in one shows in the other without reopening.

**Reads only**, but for the Accounts picker. No other switch: settings, trust and the board are live stores; checks, human
paths, `git.prAvailable`, `git.autoMergeGuard` (only while auto-merge is on, as Settings reads it) and
`git.mainCi` (what main's last look at the default branch's CI found; no `gh run` call) are read again
when those change and on window focus. Nothing in the panel comes from an agent or a repository
file other than what main already vets (the checks list is shown as accepted only after the person accepted
its hash); every action is a person's click that opens the place they already change it.

**Settings anchors.** The Settings route takes `anchor` and `projectId` (`settingsAnchorId`): Settings
waits up to 60 frames for the block, scrolls to it, focuses it, then drops the anchor. Before leaving, the
board's route is replaced with `open: true`, so Back reopens the board's viewer with the panel. Every action of the panel
that opens Settings also passes the board as `from`, so Settings › Projects shows **Back to the board**
([the way back](screen-settings.md#the-way-back)), which returns to it with the panel open. "Trust this project…" beside the
Autopilot switch and the landing hold's links to Settings on the board (`LandingHoldBar`) do the same; in Review, which has no board,
the landing hold's links pass none. Anchors: `project`, `project-setup`, `checks`, `landing` (How work lands; per project), `verify`, `autopilot`, `human-paths`.

## Main stays green

Each change is verified alone, but two verified changes can still break the default branch together (a
renamed function and a new caller; two migrations with the same number). With auto-merge and parallel
agents nobody watches main's CI, so oIDE does (`MainCiWatcher`, `apps/desktop/src/main/services/main-ci.ts`).

- **When.** After each background fetch round and **before** its PR poll (`GitService.mainCiPoll`), so the
  auto-merge in that poll decides on this round's state; one project at a time. The PR watcher's rules:
  trusted projects only, gh installed and signed in, never offline, no git remote → nothing; a gh error
  backs off per project (`interval × 2^(n-1)`, at most 2 h). With Settings › Agents › Fetch interval at 0
  nothing looks: `git.mainCi` says `fetch-off` and Readiness reads Off.
- **What.** `gh run list --branch=<default> --limit 30 --json databaseId,workflowName,status,conclusion,url,headSha,event,createdAt`
  (`GhCli.runList`), the default branch being `origin/HEAD` else the main checkout's branch
  (`GitService.defaultBranch`). Per workflow, the latest **finished, decisive** run counts
  (`latestPerWorkflow`): `failure`, `timed_out`, `startup_failure` are red, `success` green; cancelled,
  skipped and neutral runs and pull request events say nothing. So does a run that failed **only on jobs no
  runner took** (`failedOnlyWithoutRunner`: every job that did not pass has no steps, "not acquired by
  Runner", the `no-runner` of the [PR CI rule](#ci-that-did-not-run-no-runner-knock-on-cancels)): the watcher
  reads the jobs of each workflow's latest red run (`gh run view <id> --json jobs`, `GhCli.runJobs`) and passes
  over such a run, so the run before it decides: no card, no hold, no fixer for a runner GitHub never gave.
  Not asked: a `startup_failure` (the workflow file itself) and the red run the last look already counted; at
  most 10 runs a look (`MAIN_CI_MAX_JOB_LOOKS`; the rest count as red); jobs gh cannot read count as red. A
  run passed over is asked again on each look, since `ci-rerun.yml` re-runs its jobs under the same run id
  and the re-run's result decides. Only the workflows a look returned are
  kept: one that left the 30-run window (renamed, deleted, rarely run) is forgotten, so it can neither
  hold the auto-merge nor read as failing.
- **Red.** A workflow that turns red (or is red the first time oIDE looks) adds **one** card, author
  `oide`, to the project's board with Autopilot on, else its first board (`pickBoard`), in the first
  column that is not the queue (`cardColumn`): never the queue, a person approves the fix like any
  other card. Title `<branch> is failing: <workflow>`; body: the run link and commit, the failing jobs
  (`gh run view <id> --json jobs`, `GhCli.runFailedJobs`), the commits since the last green run of that
  workflow (`git log --first-parent <green>..<red>`, at most 30; `#123 title` for squash merges and
  GitHub merge commits, else the short sha and subject) and `## Acceptance criteria`. An open card with
  the same title (made on another computer) is adopted instead of doubled.
- **One card per failure.** A workflow that turns red while another red workflow's card is open joins
  that card (an oIDE comment `<workflow> is failing too: <run link>`) instead of adding one; two
  workflows broken by the same merge share one card.
- **Still red.** While the card is open (on the board, not in a done column), nothing more; it follows the
  latest red run. Closed or deleted while still red: only a failing run newer than the last one seen while
  it was open adds a new card. No board: nothing written; a newer failing run tries again.
- **Green again.** Once none of the card's workflows is red, one oIDE comment, `<branch> is green again.`
  (the card does not move: a person or the card's agent closes it; a fixer card whose fix landed moves to Shipped).
- **Through the fixer.** With [Fix main on its own](#red-ci-on-main) on and a board with Autopilot on, a workflow
  that turns red goes to the fixer card at the top of the queue instead of this card (unless its failed jobs never
  ran or were cancelled).
- **Hold.** Settings › Projects › Ask the forge to merge › **Hold while main is red**
  (`agents.landing.autoMerge[project].holdWhileMainRed`, on by default): while a workflow is red, the
  auto-merge (`GitService.autoMergePrNow`, through `git.mainCiHold`) asks GitHub for nothing new into
  that branch, says so once per PR head (an info toast) and counts `pr_auto_merge { held_main_red }`;
  it asks on the next PR lookup once main is green. An auto-merge already asked for is left on. Only a
  current look holds: never with the background fetch off, nor on a look older than a day
  (`MAIN_CI_STALE_MS`).
- **Remembered** per project in oIDE's own database (`ui_state`, `main-ci:<projectId>`): each workflow's
  state, last run, last green commit and the card. Never in a repository or `board.json`.
- **Readiness.** The Main CI station (above) reads `git.mainCi` (`MainCiStatus`: `reason`, `branch`,
  `state`, `workflows`, `error`, `holding`), so without gh, untrusted or offline it says why.

## CI that did not run (no runner, knock-on cancels)

A PR check that failed without running anything is not a result about the code: on PR #161 "Unit tests
(macos-latest)" failed with "The job was not acquired by Runner of type hosted even after multiple
attempts" and had no log; on PR #154 a macOS job was cancelled only because Windows failed. Waking the
builder for those spent a turn to report that GitHub had no runner. Nothing is rerun to hide a flake:
jobs that produced no result are simply not reported as failures.

- **Sort.** When a PR lookup sees its checks end in `failure`, `PrWatcher` asks `sortCi` (`GitService.sortCi`)
  before it stores the PR. For each failed check that is a GitHub Actions job (details link
  `…/actions/runs/<run>/job/<job>`) it reads the run's jobs (`gh run view <run> --json jobs`,
  `GhCli.runJobs`, at most 5 runs per lookup) and sorts them (`sortCiFailures` in `packages/git/src/gh.ts`):
  **infrastructure** is a job with **no steps** (`no-runner`: no runner picked it up, "not acquired by
  Runner") or a job **cancelled while another check failed** (`knock-on`: a matrix's fail-fast).
  **Code** is everything else: a job that ran and failed or timed out, a job cancelled on its own (a
  timeout, a person), commit statuses, other CI, and any run gh could not read (as before: the builder
  is woken). The result is `summary.pr.checks.notRun` (`{ name, reason }`, names from `checks.failing`),
  read once per PR head and set of failed checks. Trusted projects only.
- **Only infrastructure failed.** No agent turn. Once per PR head (`ci-not-run:<sha>` in the PR auto-fix
  state): one oIDE comment on the PR through the user's `gh` (`gh pr comment`: "CI did not run `Unit tests
  (macos-latest)`: no runner", one line per check, names in code spans), a warning toast "PR #12: CI did
  not run (no runner). Nothing for <agent> to fix; rerun the jobs from the PR's checks." and
  `pr_autofix { kind: ci, outcome: not_run }`. The Wall tile's CI badge reads **did not run** (amber);
  clicking it opens the PR's Checks tab, where a person reruns the jobs. The PR fix streak is untouched.
- **Any code failure.** The builder is woken as before (`ci-failure`), listing only the code failures;
  `failedCount` leaves out the checks that did not run.
- With Settings › Agents › Fix pull requests › CI off, nothing is sent or commented; the badge still says
  "did not run". Main's own CI watch ([Main stays green](#main-stays-green)) leaves cancelled runs out and
  passes over a run that failed only on jobs no runner took.
- **Tests.** `packages/git/test/gh.test.ts` (sorting failed PR checks), `services/git.test.ts` (PR
  auto-fix: no runner, mixed failures, sort cache), `services/pr-watch.test.ts`, `PrLink.test.tsx`.

## Telemetry

`autopilot_toggled { enabled }`, `autopilot_start { outcome: started | held, reason?, reordered?, pick?, pool?, waited?, waited_most? }` (`waited` and `waited_most` on a start: how long the card waited since its approval, a bucket, and the reason that took the most of it, [below](#why-a-card-waited); `pick` and `pool` [1, 2, 3+]: how a start picks its account and from how many, [above](#which-account-a-start-uses), never which; a hold once
per change of reason per board; `reordered` on a start: it passed over cards of the same priority that name
files running work touches, [above](#cards-that-touch-different-files-first); `main_failing` among the reasons), `autopilot_main_hold { kind: started | ended | check_again, outcome? }` (a hold on main starting, ending and why, and each Check main again with its answer), `autopilot_budget_hit { kind: tokens | time }` (once per hit), `autopilot_triage { outcome: started | round | ready | needs_person | failed, cards, pick?, pool? }` ([How Autopilot drives triage](#how-autopilot-drives-triage); `cards` a count bucket), `autopilot_long_wait { reason, cards, when: running | start }` (with each warning that [cards wait too long](#cards-that-wait-too-long)), `main_fix { outcome: started | landed | failed | waiting_person, source: checks | ci | both }` ([Fix main on its own](#fix-main-on-its-own), once per step per fixer; `source`: what was red, a declared check, main's CI or both), `main_ci_watch { outcome: red | green }` (once per change, per
workflow), setting keys `agents.autopilot.*`; from the renderer
`autopilot_hold_action { reason }` (the link beside the board's line was used, by hold),
`autopilot_waiting_list { action: opened | open_agent, wait? }` (Show them, and what the agent opened from it waits for),
`autopilot_readiness_opened { from, ready }` and `autopilot_readiness_action { station }` (`accounts` for the
Accounts station's Choose…, `project-setup` for Go on with project setup); from main `pool_saved { pick, size }` when the account pool or its strategy is
saved (a count bucket, never which accounts or CLIs) ([telemetry](telemetry.md)).
Builders' proposals count in `card_proposed { by, outcome }`.

## Flow numbers

Each start is reported through the `onStarted` dependency, with the card and the time the person
approved it (read during the evaluation, before the approval is spent). Core records it as the
agent's `card_started` and `card_approved` flow events, so the Usage screen's lead time and the
board header's line run from the approval ([screen-usage](screen-usage.md#flow)). Local only, never sent.

### Why a card waited

The same `card_approved` event says why the card waited until then: `dispatch` (`FlowDispatch`, `{ ms }`), milliseconds
per `DispatchWaitReason`, which add up to approval → start. The total and every Usage › Flow number are unchanged. A
card a person started by hand has none, nor has the [fixer of a failing main](#fix-main-on-its-own).

The reasons are the [governor's](#the-governor-hard-rule-6) without `nothing_eligible`, plus `blocked`, `needs_person`,
`off` and `closed`. One holds at a time, the first that applies (`dispatchWaitReason`):

1. `blocked`: a card in Blocked by is not done, whatever triage says;
2. `untrusted` or `paused`;
3. no `ready` verdict yet: `needs_person`, or the account line that holds the triage itself (also while the board names
   another hold), or `triaging`;
4. the board's hold; `main_failing` while only main's fixer may start; `no_slot` when nothing holds and another card was
   started first. An approved card whose own live agent keeps it from starting counts as `no_slot` too.

`off` is Autopilot off for the board, from the switch or, for a card approved before the board was switched on, from
its approval; it stays `off` while oIDE is closed. On other boards `closed` is the time from the last saved evaluation
to the first one after a start, and any gap of more than 5 minutes between evaluations (the computer slept).

The ledger is `DispatchWaits` (`services/dispatch-waits.ts`), kept in `ui_state` under `autopilot:waits`: the last
evaluation's time and, per board and card, the approval's time, the reason now, since when, and the milliseconds before.
Only dispatching evaluations touch it (a plain status read writes nothing), once each at their end, after triage; the
switch and a deleted board write it too. A new approval starts a new entry. An entry goes when its card starts, leaves
the queue or loses its approval, and with its board. A board that could not be read keeps its entries. On the first run
with the ledger, a card that already waited on a board that was on counts from then: nobody recorded why it had waited.

### Cards that wait too long

An approved card has waited too long once its waits in the ledger, without the time it was `blocked`, reach 4 hours
(`AUTOPILOT_LONG_WAIT_MS`, a constant). The time oIDE was closed counts. Two exceptions (`AutopilotService.longWait`):

- a **blocked** card counts only when it is stuck: blocked for 4 hours (`blockedSince`, closed time included) and none of
  its open blockers has a live agent or is itself an approved card in the queue (that one waits, or is worked on);
- a card a live agent already works on does not count.

`AutopilotBoardStatus.longWait { cards, reason, others?, since }` says it: all such cards, what most of them wait on now,
how many wait on something else, and when the one that waits the longest was approved. The text is the same everywhere
(`boardLongWaitText` in `packages/protocol/src/autopilot.ts`, in the words of `autopilotHoldText`): "6 approved cards on
Backlog have waited more than 4 hours: Autopilot is paused", or "…: 4 because Autopilot is paused, 2 for other reasons". It
shows in the status bar, its popover and the board line's tooltip ([UI](#ui)), and in one warning toast with **Open board**
(`notify` with `openArtifact`).

- **How often**: once per board and reason. A new reason warns again; a reason already said comes again only after the
  board had no long wait in between, so holds that take turns (a full computer, then the plan) do not repeat.
- **At the next start** the first evaluation warns again, with the reason it finds, never "closed". It goes through the
  start-up notices (`notify` / `flushNotices` in `core.ts`), so it is not lost before the window has loaded.
- **A board switched off** while approved cards waited is warned about once ("Autopilot is off"), also over a restart
  (`offWarned` in the ledger), until it is on again. Its approvals are read first: cards started or moved by hand do not
  count. A board that never had Autopilot on is not in the ledger, so it never warns.

The warning only tells: it starts nothing and changes no card, approval or setting.

## The line, end to end

The stations were built as separate cards, each with its own tests; the seams between them are tested
in one file, `test/integration/autopilot-line.test.ts` (plain Node, the real IPC router and services,
tools/fake-claude as every agent, and a fake forge: a `FakeForge` answering the command lines a real
`GhCli({ run })` sends, with the branch really pushed to a bare origin). One card, nobody clicking
(`.oide/permissions.json` allows the fake agent's two commands, so nothing waits for a permission):

| # | Station | What the test pins |
| --- | --- | --- |
| 1 | Approval | the default board (column roles); a card with `## Acceptance criteria` added by the person into the queue is `approved` (`artifacts.boardApply`) |
| 2 | Dispatch | Autopilot on, Max running 1, Bypass allowed and the default: the agent starts with no click in **Auto**, `worktree-from-main`, linked to the card; the approval is spent (gone from `artifacts.boardApprovals`) and a later evaluation starts nothing more; the card is In progress |
| 3 | Checks | `.oide/checks.json` has a check that fails until `fixed.txt` exists: exactly one check-failure message, the builder's fix, the checks pass |
| 4 | Reviewer | reviewer on (fake-claude `reviewer-criteria`): the last criterion unmet → one feedback "1 unmet criterion" → the builder's fix → every criterion met; gate states `checking → fixing:checks → checking → reviewing → fixing:review → checking → reviewing → verified`; no permission prompt on the way |
| 5 | Landing | Verified at round 2; the card moves to In review once, the gate's outcome leading its comment; the PR is opened by oIDE (`openedBy: 'oide'`, one `gh pr create` for the agent's branch into `main`), and the pushed head's tree **is** the verified fingerprint; the card gets "oIDE opened PR #N after verification: <url>" |
| 6 | Auto-merge | the base branch is protected (fake `gh api …/protection`: a required check and review); over three PR lookups oIDE runs exactly one `gh pr merge N --auto --squash --match-head-commit <verified head>` |
| 7 | Merge | the fake forge merges; one lookup later the agent is archived `merged` with the merge commit and the card is Shipped with "Merged (pull request #N)" |
| 8 | Flow | `flow_events`: `card_approved` (the approval's own time), `card_started`, `started`, three `submitted`, `gate_verified` (value 2), `pr_opened`, `merged`, in time order; `usage.stats` shows 1 shipped, lead time from the approval (`fromApproval: 1`, merge − approval), gated 1, first pass 0, rounds `[0, 0, 1, 0]`; `usage.boardFlow` the same lead from `approval` |

Each station records itself as it passes and the test ends by comparing the list with all eight, so a
station skipped or reordered fails it. It has a 120 second limit (`LINE_BUDGET_MS`). Measured 2026-12-22 on a
32-CPU Windows computer with other agents working: about 25 seconds alone, 27 to 32 in `pnpm test:stress --rounds 3
--hog 16`, and 58 to 95 alone while file work in `%TEMP%` was slow (a `git status` there took 677 ms, 23 ms in another
folder), which the earlier 60 second limit did not allow for. No wait outlives the limit less 2 seconds, so a station
that stalls fails with its own name ("Timed out waiting for the gate ends"), not as a test timeout.

Negative runs in the same file, each stopping where it should:

- **A change to `.github/workflows/`** (fake-claude `review-workflow`): the gate ends `needs-person`
  (built-in pattern, [human-paths](human-paths.md)); no `gh pr create`, no `gh pr merge`, the branch is
  never pushed, no PR comment, no `pr_opened` or `gate_verified` event; the card waits In review.
- **A rate-limited account** (another agent on it hit fake-claude `rate-limit`): Autopilot holds
  `rate_limited` with the card as next; no agent, the approval not spent, the card still in the queue.
- **A second approved card** with Max running 1: holds `no_slot` while the first works, its approval
  kept; once the first submits and stops working, the next evaluation starts it.

Station 5 also pins the seam between board-follow and the gate ([verification](verification.md#board-cards)):
the card stays In progress while the gate sends work back and moves to In review once, when the gate
ends, so the card's oIDE comments are exactly three: "Verified · checks 1/1 · reviewer pass · after 2
rounds of fixes" (with the agent's summary), the PR, and "Merged (pull request #N)". The workflow run's
card gets one comment, "Needs a person: touches .github/workflows/ci.yml".

The Playwright e2e `apps/desktop/e2e/autopilot-line.spec.ts` walks the happy path through the real UI
(board → Wall → Review → board) with a local merge, since e2e has no fake `gh`; its setup (shared with
`autopilot-screen.spec.ts` in `e2e/autopilot-setup.ts`) switches Triage before dispatch off, as the fake CLI runs
no triage agent.

## The line as a graph

`packages/protocol/src/autopilot-line.ts` (pure, no I/O) is the one definition of the line that the Autopilot screen
draws and edits and that main counts past runs against. The [Autopilot screen](screen-autopilot.md) draws it.

**Stages** (`LINE_NODES`, the Zod enum `LineNode`): `approved` (a person approved the card), `dispatch` (the
governor: slot, plan usage, pace, daily cap, review limit), `setup` (worktree and setup), `build` (the builder
agent), `checks` and `review` (the verification gate, drawn as one Gate group), `needs_you` (handed over, paths that
need a person, over budget), `verified` (a milestone), `landing`, `shipped` and `closed` (discarded, or archived
without a merge).

**Edges** (`LINE_EDGES`, id `<from>-<to>`): `flow` approved → dispatch → setup → build → checks → review → verified
→ landing → shipped, plus checks → verified while the reviewer is off; `send_back` checks → build and review → build;
`hand_over` checks → needs_you and review → needs_you; `feedback` needs_you → build; `retry` landing → build
(conflicts or a failed landing re-check); `close` needs_you → closed and landing → closed.

**What the settings change** (`lineGraph(settings, { projectId?, checksCount?, humanPathsCount? })`):

| Setting | Effect on the graph |
| --- | --- |
| `agents.verification.reviewer` (off by default) | off: `review` is off and checks → verified is drawn; on: checks → review → verified, run by "Reviewer agent · <CLI>" (`reviewingCli`, the CLI the settings ask for: the drawing gets no detection, so the readiness panel may name another when that one is not found) |
| `agents.verification.checks` | off: `checks` is off; work passes it by on its flow edges, it sends nothing back and hands nothing over |
| `agents.verification.maxRounds` | both send-back edges read "at most N rounds" |
| `agents.autopilot` | dispatch chips: usage ceiling %, starts per day, review limit, gate reserve |
| `spawn.defaultProvider`, `techniques` (on by default), `agents.autopilot.maxTokens`/`maxHours` | build chips and "Builder agent · <CLI>" (a project's `agents.autopilot.models` and `extensions` are not drawn) |
| `landingModeOf(settings, projectId)` | the landing chip (Manual, Pull request, Merge into main; "Per project" with no project); Manual is run by You, the others by oIDE |

**Where a live agent is** (`lineNodeOf(summary)`): queued for a slot → dispatch; starting → setup; running, asking
or fixing a send-back → build; the gate checking (or held because main fails the same checks) → checks; reviewing →
review; the gate failed, needs a person, checks that did not run, an error or over budget → needs_you; Verified,
waiting to land or in the landing queue → landing. Undefined for reviewers, artifact agents, agents in the project
folder and archived agents.

## Past runs

`autopilot.runs { range, projectId?, startedBy? }` (`packages/protocol/src/autopilot-runs.ts`, built by
`apps/desktop/src/main/services/autopilot-runs.ts`) turns each agent's `flow_events` trail into the line's stages, so
a person can look at how past runs went: per stage how many runs reached it and how long they stayed, how often
each loop was taken, and the runs themselves with their steps.

- **Which runs.** The range is local calendar days, as Usage (`rangeStart`). Main reads the whole trails of the agents
  with an event in it (`FlowRepo.trailsSince`) and each agent's row (`AgentsRepo.list`, archived agents included) for
  its title, CLI and `spec.autopilot` / `spec.schedule`. Only branch agents count (no reviewers, artifact agents,
  board planners or video exports); a trail without a row is left out. `startedBy` `autopilot` (the default) keeps
  the agents whose spec has `autopilot`; `any` adds schedule and hand-started ones (`LineRun.startedBy`).
- **Time per stage** (`msByNode`) reuses Usage › Flow's `trails` and `stagesOf`: before the start and slot waits →
  dispatch, setup → setup, working → build, checks → checks, review → review, waiting for you → needs_you, landing
  → landing. A merged run is timed approval (or start) → merge, exactly as Usage; one that did not merge is cut at
  its discard, its archive, or now while open (`stagesOf(trail, until)`: its unanswered wait for a person runs to the
  cut, and dispatch runs to the cut while it never started). `leadMs` is that whole span; `msByNode` adds up to it.
  Usage › Flow never passes `until`, so its numbers are unchanged.
- **Steps and edges** come from the events in order: `card_approved` → approved, dispatch; `setup` (its start) →
  setup; its end or `started` → build; `submitted` → checks; a review's start (`review_done` minus its time) → review;
  `sent_back` → build by `send_back` on checks → build (value 0 checks, 2 conflicts) or review → build (1), or by
  `retry` on landing → build while landing; `gate_verified` → verified, landing; `gate_needs_person` / `gate_failed` →
  needs_you by `hand_over` from the gate step it was in; `feedback_sent` after a hand-over → build by `feedback`;
  `merged` → shipped; `discarded` / `archived` → closed by `close` (counted on needs_you → closed or landing →
  closed when it was there). A merge whose landing spent time `out` counts one `retry` when no landing send-back did.
  Loop edges count every time; `flow` edges once per run that took them. A step's `ms` is the time to the next
  step (an open run's last step: to now); milestones (approved, verified, shipped, closed) have none.
- **Send-backs.** `sentBack { checks, review, conflicts, unknown }` from the `sent_back` events; the rounds a gate end
  counts beyond the `sent_back` events since the gate end before it were recorded before those events existed and
  go under `unknown`. `rounds` is their sum.
- **Why cards waited** (`LineRun.dispatch`, `AutopilotRuns.dispatch`), from the `dispatch` value of the run's
  `card_approved` event ([Why a card waited](#why-a-card-waited)): milliseconds per `DispatchWaitReason`, with the time
  queued for a running slot after the start (`slot_wait`) added to `no_slot`. Reasons that exceed the time before the
  start are cut to it in proportion. What is left of `msByNode.dispatch` is not recorded (`dispatchUnrecordedMs`): runs
  from before the recording, and short gaps. So the parts always add up to the run's Dispatch time. The range's total
  (`LineDispatch`, summed by `dispatchTotals` over every run, not only the listed ones) has `ms` and `runs` per reason,
  `groupRuns` (each run once per group: `blocked`, `slot` for `no_slot` and `gate_reserve`, `held` for the rest;
  `dispatchWaitGroup`), `unrecordedMs` and `unrecordedRuns`. Both are absent when there is nothing to say.
- **Totals.** `nodes` (runs that reached each stage, median and p90 of the time of those that spent any), `edges`
  and `outcomes` (merged, discarded, archived, open) count every run of the range; `runs` lists the newest 200 (by
  approval, else start; `LINE_RUNS_LIMIT`) and `more` says there were others.
- **Local only.** Titles and card titles go to the window that asked; no telemetry event carries any of it, and no
  MCP tool or extension API reaches the command. The browser mock (`pnpm dev:web`, `lib/mock/autopilotRuns.ts`)
  answers with six runs, some with loops, one that waited days on Dispatch and one with no recorded reasons.

## Tests

`apps/desktop/src/main/services/autopilot.test.ts` (fake clock and timers, fakes for the supervisor,
accounts and store: eligibility, order, every governor line, reasons, the switch, restart, several
boards taking turns, cards that touch different files first: a `src/y.ts` card before a second `src/x.ts`
card, a P0 that overlaps before a P1 that does not, a running agent's changed files; why a card waited: the waits
handed to `onStarted`, no ledger from a status read, triage held by the usage ceiling; cards that wait too long: 3 h 59
and 4 h, once per reason, a restart, blocked and stuck cards, a board switched off or never on),
`apps/desktop/src/main/services/dispatch-waits.test.ts` (the ledger: times that add up, the order of the reasons, a
restart, sleep, the board off and on, a new approval, one write per evaluation; the long waits),
`apps/desktop/src/main/services/autopilot-runs.test.ts` (past runs: a merge after a checks and a review send-back
whose stages add up to its lead time, a discard while it needed the person, an open run cut at now, rounds from
before `sent_back` under `unknown`, why cards waited adding up to Dispatch, retries, starters, the project filter, 200 runs and `more`, an archived agent's
title and the card title from the store), `apps/desktop/src/main/handlers/autopilot.test.ts` (`autopilot.runs`
refuses an unknown range),
`apps/desktop/src/main/services/card-files.test.ts` (`cardFiles` finds paths and ignores code,
`pathsOverlap`, `pickLeastOverlapping`),
`apps/desktop/src/main/services/main-ci.test.ts` (main stays green: one card, one card for two broken
workflows, a later failure joining it, green comment, closed cards, adoption, the board, a red workflow
leaving the run window, a run that failed only on jobs no runner took, fetch off, stale memory,
untrusted/offline/no gh, back-off, the hold), the
`main stays green` cases in `git.test.ts` (auto-merge held while red; the watch runs before the round's PR
poll), `readiness.test.ts`,
`test/integration/autopilot.test.ts` (fake-claude `review` scenario: two cards with Max running 1, a
card an agent moved or edited, a blocked card, restart, the long-wait warning held until `flushNotices`), `test/integration/autopilot-line.test.ts` (the
whole line, [above](#the-line-end-to-end)), `test/security/autopilot.test.ts` (no agent,
extension or file reaches the switch; untrusted projects; Spawn cannot forge the mark),
`Board.test.tsx`, `StatusBar.test.tsx`, `Wall.test.tsx` (each tip's moment, none with Autopilot off), `Settings.test.tsx`.
Gate reserve (`autopilot.test.ts`): Max running 3 with two builders running and a third checking holds the card
(`gate_reserve`), keeps holding while the gate reads `reviewing` before the reviewer spawns, the reviewer then takes the free slot and Verified starts the card; an early reviewer (Review while the checks wait) already has its slot, so nothing more is kept; a review sent back keeps the slot until the fix turn resumes; a reserve of 2 with one or two
gates waiting; nothing kept with `gateReserve` 0, Max running 1 or 2, or the reviewer off; nothing for a machine retry
or a checks list waiting for an accept; reviewers, artifact agents, archived builders and builders still in their turn
not counted; the fixer of a failing main past it, Pause still holding it. `checks-slots.test.ts`: its cards are not
"about to start" for the batch planner. `badgeTips.test.ts`, `Board.test.tsx` and `Settings.test.tsx`: its tip, line
and setting.
The model a start uses (`autopilot.test.ts`): a preset, One model, Codex and Antigravity slugs, Model versions, an
unlisted project as before, a deleted preset or custom model, the fixer, and triage's pool untouched; the block in
`screens/Settings/ProjectAutopilotModels.test.tsx`.
The extensions a start may use (`autopilot.test.ts`): an unlisted project as before, a list, an empty list, Codex and
Antigravity, the fixer; the block in `screens/Settings/ProjectAutopilotExtensions.test.tsx`.
The code index line (`autopilot.test.ts` with the real `ExtensionsService`; its rules in `extensions.test.ts`; the cut-off card in `board.test.ts`).
Account pool: `packages/protocol/src/autopilot-pool.test.ts` (settings defaults and validation, the effective
pool, round robin and its wrap-around, least usage and its tie-breaks, the pool's one hold and earliest retry). The pool in `autopilot.test.ts`: round robin over two Claude Code
accounts (A then B, `accountId` absent for `default`), alternating with the pace, the cursor
after a restart, least usage, a rate-limited and a signed-out member skipped, the whole pool holding (reason in
the picker's order), a Codex member, Max running 5 shared by two Claude Code accounts (round robin and least usage) and by a Claude Code + Codex pool (the 6th start holds with `no_slot`), `nextAccount`, the switch-on dialog; `Board.test.tsx` the lines.
The Accounts station's states in `readiness.test.ts` (each member state, and the count); in `Board.test.tsx` Sign in, Install… and the inline picker (two accounts and
Least usage save the pool, the last member can't be unchecked, a removed account reads Missing and Use Spawn's
default clears it) and in `Settings.test.tsx` (the same picker, a change from elsewhere showing at once, a pool
reduced to one showing its saved strategy); `pool_saved` in `telemetry/observers/settings.test.ts`.
Fix main on its own: the `Fix main on its own` cases in `autopilot.test.ts` (one card at the top of the queue, started
past the hold while the others wait, past the daily cap and review limit but not Pause, an edited or forged card,
the setting off, a failing fixer and no second one, landing and the next card, waiting for a person, main passing
first), `base-checks.test.ts` (the excerpt handed over once, the last passing commit, `lookNow`), `verification.test.ts`
(never `base-failing`), `local-landing.test.ts` (merges first), and `test/integration/autopilot-fix-main.test.ts`
(end to end with fake-claude: local landing, and the forge's auto-merge while main's CI is red).
Red CI on main: the CI cases in the same `autopilot.test.ts` block (the card with the run, jobs, merges and log;
Shipped once landed and green; failed when red on a commit with the fix; one fixer for both signals, either order;
no fixer with the setting off, for jobs that never ran or were cancelled, or while another fixer works),
`main-ci.test.ts` (the watcher asks the fixer first, falls back to its own card), `packages/git/test/gh.test.ts`
(`runFailedLog`, `cleanLog`), and the fake-gh cases in `test/integration/autopilot-fix-main.test.ts` (a red run
starts one fixer that lands and turns CI green; a local hold and a red run on the same commit share one fixer).
Budget per card: `services/card-budget.test.ts` (fake clock: pause after the turn, never in it; reviewer
tokens; working time; who has a budget; Continue), `test/integration/card-budget.test.ts` (fake-claude:
an Autopilot card over its token cap is paused after its turn and continues only on the person's Resume;
a reviewer's tokens count; a hand-started agent only with the option on), `packages/store/test/flow.test.ts`
(migration 9) and `repos.test.ts` (`cardTokens`), `usage-flow.test.ts` (a card with two hits in the range
counts once, a hit before it not at all) and `flow-model.test.ts` (the tile), `git.test.ts` (PR auto-fix
skips a held card), `Settings.test.tsx` (Per card controls), `Wall.test.tsx` (the over-budget tile and
Continue, the Budget badge's spend) and `BudgetNote.test.tsx`. The service tests also cover a hit at a
turn that ends in an error (held, re-paused, Continue from the spend), and the gate after Continue.
