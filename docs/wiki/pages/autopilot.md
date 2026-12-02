# Autopilot dispatch

The board is the queue. With Autopilot on for a [kanban board](kanban-boards.md), oIDE starts an agent
for the next card a person approved into the board's queue column, whenever there is room, with no
click. Decision: [ADR 0039](../../adr/0039-autopilot-dispatch.md). It is the second station of the
Autopilot line sketched in [software-factory-gap](software-factory-gap.md); the first is the
[verification gate](verification.md#the-verification-gate), the last is landing
([ADR 0038](../../adr/0038-landing-policy.md), [verification](verification.md#landing-open-the-pull-request-once-verified)).
How the stations fit together is tested in one run: [The line, end to end](#the-line-end-to-end).

Code: `apps/desktop/src/main/services/autopilot.ts` (`AutopilotService`, created in `services/core.ts`
next to `AgentStarterService`), `packages/protocol/src/autopilot.ts` (hold reasons, status schema,
constants), IPC handlers `apps/desktop/src/main/handlers/autopilot.ts`, renderer store
`stores/autopilot.ts`.

## When a card starts

Eligible, all of:

- its board has Autopilot on (local switch, below) and belongs to an open, **trusted** project;
- it is in the board's queue column (`roles.queue`, [column roles](kanban-boards.md#column-roles));
- a person approved it and it is unchanged since (`approved`, [approval](kanban-boards.md#approval-by-a-person));
- it is not blocked (`isBlocked`, [Blocked by](kanban-boards.md#blocked-by));
- no live agent (on the Wall) is linked to it.

Order: the board's select property named Priority (`P<n>` names by number, P0 first; other names in
option order; cards without one last), then position in the column (`orderQueue`).

## The start

1. The approval is spent first (`ArtifactStore.consumeBoardApproval(board, card, seen)`, under the
   board's lock, only if the card still hashes to the content the goal was built from). One approval,
   one start; a crash or a restart after this never starts the card again.
2. `AgentsService.spawn(spec, { autopilot: true })` with Spawn's defaults: the project's default model
   strategy, the techniques on by default, the CLI Spawn preselects (`spawn.defaultProvider` when that
   CLI is found) and its account (`spawnDefaultAccount`), `workIn: 'worktree-from-main'`, the board as a
   context chip, the project's default mode **capped at Auto** (never Bypass), title = the card's title,
   `autopilot: { boardId, cardId, cardTitle }`.
3. One board batch, author `oide` (`authorName` "Autopilot"): `link_agent`, and `move_card` to the
   in-progress column. A failed spawn leaves the card in the queue, unapproved, with a warning notice
   ("approve it again to retry"); nothing retries it.

The goal is `goalForCard(board, card, ids, { approvedOnly: true })` (`@oide/protocol`): only the title and
body (what the approval covers), the board and columns by id. No properties, comments or names an
agent could change without voiding the approval.

An Autopilot agent is an ordinary agent otherwise: it asks the person for permissions and questions
(Autopilot answers nothing), goes through the gate when it submits, and cannot start agents
(`agents_start` is not offered: `AgentStarterService.canStart` and the launch contract check
`spec.autopilot`, as for `startedBy`).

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
| Back pressure | `review_wip` | fewer than `agents.autopilot.reviewWip` (5) Autopilot agents wait for the person: ready for review and not Verified (and not in the gate), gate failed or needs a person, has a question, needs permission, or an error (as "Needs you" counts it, so a broken setup cannot use up the queue) (`waitsForPerson`) |
| Signed in | `signed_out` | the Claude Code account is not known to be signed out (an agent on it hit an auth error); opening its sign-in terminal clears that (`AccountsService.signInStarted`) |
| Trust | `untrusted` | the board's project is open and trusted |
| Something to start | `nothing_eligible` | an eligible card |
| Daily cap | `daily_cap` | fewer than `agents.autopilot.startsPerDay` (20) starts from this board today (local day) |
| Rate limit | `rate_limited` | no `rateLimitedUntil` ahead for the account, nor less than 2 minutes after it (`AUTOPILOT_RATE_LIMIT_MARGIN_MS`), and no agent on it `rate-limited` |
| Usage ceiling | `usage_ceiling` | the account's `tightestWindow` below `agents.autopilot.usageCeiling` (0.8); Antigravity has no windows |
| Slot | `no_slot` | `supervisor.runningCount(account) < maxRunning`, no agent queued on the account, and one start per account per minute (`AUTOPILOT_PACE_MS`) |

The account is the one Spawn would preselect (Claude Code: `spawnDefaultAccount`; Antigravity: its one
sign-in). The board is the queue: Autopilot never adds a second queue in the supervisor.

**Evaluation** is serial and event-driven: an agent's status or gate state change, an agent archived
or removed, `artifacts.changed` for a board with Autopilot on (and the list), a plan-usage or
rate-limit change (`AccountsService` `onChange`, not token counts), a settings change, a trust change,
plus a 60 second safety net (`AUTOPILOT_TICK_MS`) and a wake-up at the end of the pace or the margin.
Events are coalesced (250 ms). A failed start counts toward the pace. A rate-limited agent is never
resumed by oIDE.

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
start, that it runs only while oIDE is open. Declined: `forbidden`, still off.

## IPC

- `autopilot.status { boardId? }` → `{ paused, boards: AutopilotBoardStatus[] }`: every board with it
  on, plus `boardId` when given. Per board `{ boardId, enabled, next?, holding?, usage?, eligible, waiting,
  unapproved, running, startsToday }`. `usage` (0..1) is the account's tightest plan window, set only
  with `holding: 'usage_ceiling'`, so the board can say "Plan usage 84%, ceiling 80%".
- `autopilot.setEnabled { boardId, enabled }`, `autopilot.pause { paused }` → the same status.
- Event `autopilot.changed` (the status, whenever it differs from the last one sent).

No MCP tool, extension API or file reaches these ([security](security.md#autopilot)).

## UI

- **Board header** (`Board/AutopilotBar.tsx`): an Autopilot switch and a state line (`autopilotLine`):
  "Next: <card> · waiting for a free slot", "Next: <card> · starting", "Holding: plan usage above
  80%", "Paused". When the switch can't go on (`autopilotBlocker`) it stays focusable
  (`aria-disabled`) and says why in a tooltip on hover and focus, with the fix next to it: "Autopilot
  works only in trusted projects." + **Trust this project…** (Settings › Projects; also shown while
  Autopilot is on but holds on `untrusted`), "Set a Queue column in Columns and properties." + **Set
  a Queue column…** (opens the board's Columns and properties), or "Open this board's project…" /
  "Autopilot needs a board of a project…" / "This board can't be read…" (no action).
- **State line tooltip**: the line is a tab stop; while Autopilot holds, its `Tooltip`
  (`autopilotLineTip`, also its accessible description) says why, with its number ("Plan usage 84%,
  ceiling 80%.", "20 of 20 starts used today.", "Max running 3") from `AUTOPILOT_HOLD_TIPS` in
  `lib/badgeTips.ts`. Otherwise it keeps a plain `title` that shows a line cut short in full. The
  one-time tips `board.autopilot-next`, `board.autopilot-holding` and `wall.started-by-autopilot` take
  their words from the same module.
- **Nothing eligible** (`nothingEligibleText`): the line names the reason with a count, from the
  status counts `unapproved`, `blocked` (approved, waiting for a blocker) and `busy` (approved,
  unblocked, a live agent already): "2 cards are not approved by a person", "1 card waits for its
  blockers", "3 cards have an agent already", several at once as "Nothing to start: 1 not approved ·
  2 blocked · 1 has an agent", an empty queue as "Nothing to start: approve cards into <Queue>".
- **Queue column**: a "Next" chip on the card that starts first (`BoardView`, `nextCardId`), with a
  keyboard-reachable tooltip (`nextChipTip`): it promises a start only while nothing, a slot or the plan
  holds the card; paused, untrusted, signed out, the day's starts or the review limit point at the
  state line instead. Empty, the queue says "Move a card here to approve it for an agent."
- **Status bar** (`StatusBar.tsx` › `AutopilotStatus`): "Autopilot · 2 running · 4 waiting" (Autopilot
  agents working; eligible cards) with Pause / Resume, only while a board has it on.
- **Wall tile**: a "Started by Autopilot" badge (tooltip: the card it was started for); **Focus header**: "Started by Autopilot · <card title>".
- **Settings › Agents › Autopilot**: the usage ceiling (%), starts per board per day, the review limit,
  and the [budget per card](#budget-per-card) (tokens, working time, hand-started agents)
  ([screen-settings](screen-settings.md)).
- **Over its budget**: the tile's body "Over its budget: 2.1M tokens / 3 h" with Continue; `BudgetNote`
  in Focus and Review ([Budget per card](#budget-per-card)).
- **Teaching tips** (`OnceTip`, once each; the board and status-bar ones only with Autopilot on;
  [design-system](design-system.md#current-tips)): `board.autopilot-next` on the "Next" chip (not while
  paused, untrusted or signed out), `board.autopilot-holding` on the state line when it gives a
  holding reason (`autopilotHolding`), `status.autopilot` on the status bar's Pause (pressing it closes
  the tip, `acted`, and pauses), `wall.started-by-autopilot` on a tile's badge.

## Setup: readiness

The line works only when about ten switches in six places are set. The **Autopilot readiness** panel
(`Board/ReadinessPanel.tsx`, stations in `Board/readiness.ts` › `readinessStations`) lists them per board,
in order, each with its state and the one action that fixes it:

| Station | Ready when | Action (opens) |
| --- | --- | --- |
| Project | open and trusted | Trust this project… (Settings › Projects, on the project) |
| Board | `resolveRoles`: a queue and at least one done column | Set roles… (Columns and properties › Columns) |
| Cards | every card in the queue has `acceptanceCriteria(body)` (count of those without; second line "No criteria: the reviewer can only guess. Plan with an agent writes cards with them.") | Open the first one (the card, beside the panel) |
| Checks | `checks.forProject`: declared and accepted on this computer | Declare checks… (Settings › Projects › checks) / Accept (`checks.accept`, main confirms natively) |
| Gate | `agents.verification.checks`; a second line names the reviewer (`reviewingCli`, mirrors main's `wantedReviewerCli` for Spawn's default CLI) or "Reviewer off" | Open Verify work before review (Settings › Agents) |
| Human paths | always: built-ins, global and project counts (`settings.humanPaths`) | Edit… (Settings › Permissions, the board's project picked) |
| Landing | `agents.landing.openPr` `verified`, the gate not all off, `git.prAvailable` (gh and a remote) | Turn on… (Settings › Agents › Open pull requests on their own) |
| Merge | `agents.landing.autoMerge[project].on`, Landing on, `git.autoMergeGuard` reports every base protected (or the person allowed merging without required checks) | Turn on… (Settings › Projects › auto-merge) |
| Limits | always: ceiling, starts per day, review limit | Edit… (Settings › Agents › Autopilot) |

States: `ready`, `off` (an optional station the person left off: the reviewer, Landing, Merge; "Off: you
merge by hand", counted as ready, never an error), `missing`, `waiting` (after an earlier station: an
untrusted project's checks, cards without a queue) and `loading`. `readyCount` gives the header's
**"Ready: 7 of 9"** link (`AutopilotBar`, boards of a project, Autopilot on or off). A new trusted
project with a default board misses only its checks (and queued cards without criteria).

The board shows the same gap where it is: a queued card without criteria carries a quiet **No criteria**
chip ([kanban-boards › Acceptance criteria](kanban-boards.md#acceptance-criteria)). The line's input can
also come from **Plan with an agent…** ([kanban-boards › Plan with an agent](kanban-boards.md#plan-with-an-agent)):
a planning agent turns a goal into cards in Proposed, each with Why, What to build, testable acceptance
criteria, Priority, Effort and Blocked by, so Autopilot's order and the reviewer's judgement have what
they need. It never puts a card in the queue: Autopilot starts only what a person moved there.

Opened from: the header link; the switch, when it is switched on while a station is missing (after main's
first-time dialog, whatever the answer; that dialog's text points at "Ready"); Columns and properties
(footer, "Autopilot readiness…"); the board's More actions menu. Open or closed is per screen
(`useReadinessPanel`, a renderer store), so a trip to Settings keeps it.

**Reads only.** No new IPC, no new switch: settings, trust and the board are live stores; checks, human
paths, `git.prAvailable` and `git.autoMergeGuard` (only while auto-merge is on, as Settings reads it) are
read again when those change and on window focus. Nothing in the panel comes from an agent or a repository
file other than what main already vets (the checks list is shown as accepted only after the person accepted
its hash); every action is a person's click that opens the place they already change it.

**Settings anchors.** The Settings route takes `anchor` and `projectId` (`settingsAnchorId`): Settings
waits up to 60 frames for the block, scrolls to it, focuses it, then drops the anchor. Before leaving, the
board's route is replaced with `open: true`, so Back reopens the board's viewer with the panel. Anchors:
`project`, `checks`, `auto-merge` (per project), `verify`, `landing`, `autopilot`, `human-paths`.

## Telemetry

`autopilot_toggled { enabled }`, `autopilot_start { outcome: started | held, reason? }` (a hold once
per change of reason per board), `autopilot_budget_hit { kind: tokens | time }` (once per hit), setting keys `agents.autopilot.*`; from the renderer
`autopilot_readiness_opened { from, ready }` and `autopilot_readiness_action { station }` ([telemetry](telemetry.md)).

## Flow numbers

Each start is reported through the `onStarted` dependency, with the card and the time the person
approved it (read during the evaluation, before the approval is spent). Core records it as the
agent's `card_started` and `card_approved` flow events, so the Usage screen's lead time and the
board header's line run from the approval ([screen-usage](screen-usage.md#flow)). Local only, never sent.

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
station skipped or reordered fails it; it has a 60 second limit and runs in about 6 to 30 seconds.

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
(board → Wall → Review → board) with a local merge, since e2e has no fake `gh`.

## Tests

`apps/desktop/src/main/services/autopilot.test.ts` (fake clock and timers, fakes for the supervisor,
accounts and store: eligibility, order, every governor line, reasons, the switch, restart),
`test/integration/autopilot.test.ts` (fake-claude `review` scenario: two cards with Max running 1, a
card an agent moved or edited, a blocked card, restart), `test/integration/autopilot-line.test.ts` (the
whole line, [above](#the-line-end-to-end)), `test/security/autopilot.test.ts` (no agent,
extension or file reaches the switch; untrusted projects; Spawn cannot forge the mark),
`Board.test.tsx`, `StatusBar.test.tsx`, `Wall.test.tsx` (each tip's moment, none with Autopilot off), `Settings.test.tsx`.
Budget per card: `services/card-budget.test.ts` (fake clock: pause after the turn, never in it; reviewer
tokens; working time; who has a budget; Continue), `test/integration/card-budget.test.ts` (fake-claude:
an Autopilot card over its token cap is paused after its turn and continues only on the person's Resume;
a reviewer's tokens count; a hand-started agent only with the option on), `packages/store/test/flow.test.ts`
(migration 9) and `repos.test.ts` (`cardTokens`), `usage-flow.test.ts` (a card with two hits in the range
counts once, a hit before it not at all) and `flow-model.test.ts` (the tile), `git.test.ts` (PR auto-fix
skips a held card), `Settings.test.tsx` (Per card controls), `Wall.test.tsx` (the over-budget tile and
Continue, the Budget badge's spend) and `BudgetNote.test.tsx`. The service tests also cover a hit at a
turn that ends in an error (held, re-paused, Continue from the spend), and the gate after Continue.
