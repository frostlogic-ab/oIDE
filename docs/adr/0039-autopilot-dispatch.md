# ADR 0039: Autopilot dispatch: the board starts agents for cards a person approved

- Status: accepted
- Date: 2026-12-01
- Relates to: the build brief (only the user starts agents), [ADR 0027](0027-agents-start-agents.md)
  (one prompt per start), [ADR 0037](0037-board-approvals-are-local-and-tied-to-the-card.md) (a
  person's approval of a card), [ADR 0024](0024-max-running-per-account.md) (Max running per account),
  [ADR 0036](0036-verification-gate.md) (the gate), hard rule 6 (respect plan limits).

## Context

The build brief has the user start every agent. ADR 0027 let agents start agents, but asks the user
once per start ("five tickets are five prompts"). Autopilot's second station, dispatch, makes a board
the queue: oIDE starts an agent for the next card a person approved, whenever there is room, without a
click. That departs from the brief and narrows ADR 0027's prompt to "a person approved this card".
It must not become a way to spend someone's plan without them, or a path for an agent, an extension
or a pulled file to start agents.

## Decision

**The approval is the prompt.** A card starts only when all of these hold: its board has Autopilot on
(below) and belongs to an open, trusted project; it is in the board's queue column; it holds a
person's approval and is unchanged since (ADR 0037); it is not blocked; no live agent is linked to it.
Order: the board's select named Priority (P0 first), then position in the column.

**One approval, one start.** `AutopilotService` (main) spends the approval first, under the board's
lock, and only if the card still hashes to the content the goal was built from
(`consumeBoardApproval(board, card, seen)`); then it spawns; then one board batch (author `oide`)
links the agent and moves the card to the in-progress column. A crash or a restart after the spend
never starts the card again; a failed spawn leaves the card in the queue unapproved and says so.

**The goal is what the person approved.** `goalForCard` (now in `@oide/protocol`, shared by main and the
renderer) with `approvedOnly`: the card's title and body only, the board and its columns by id. No
property values, no comments and no column or board names, since an agent can change those without
voiding the approval (the card asked for "comments a person wrote"; a comment authored `user` can also
arrive in a pulled `board.json`, so none are included).

**The start is an ordinary agent, marked.** Spawn's defaults (the project's model strategy, unless the project chose
another for Autopilot: [amendment 2026-12-22](#amendment-2026-12-22-a-projects-own-model-for-autopilots-agents); every extension on for
the project, unless it has a list: [amendment 2026-12-22](#amendment-2026-12-22-the-extensions-autopilots-agents-may-use); techniques
on by default, the CLI and account Spawn preselects), `workIn: 'worktree-from-main'`, the board as a
context chip, the project's default mode capped at Auto: **never Bypass**. `AgentSpec.autopilot
{ boardId, cardId, cardTitle }` is set by main only; `AgentsService.spawn` refuses it from Spawn, from
agents (`byAgent`) and anywhere but Autopilot's own path, and that path refuses Bypass, untrusted
projects, attempts, artifact folders and the project folder. Such an agent cannot call `agents_start`
(one level, as in ADR 0027). It still asks the person for permissions and questions: Autopilot answers
no prompt.

**The governor (hard rule 6).** At most one start per evaluation, and only when every line holds:
- a free slot on the account (`runningCount < maxRunning`) and no agent queued on it: the board is the
  queue, never a second queue in the supervisor;
- not rate-limited: no start while the account's `rateLimitedUntil` is ahead, nor for two minutes after
  it, nor while an agent on the account is `rate-limited`;
- the tightest plan window below `agents.autopilot.usageCeiling` (default 0.8; Antigravity reports no
  windows, so only the other lines apply to it);
- pace: one start per account per minute, `agents.autopilot.startsPerDay` (default 20) per board per
  local day;
- back pressure: fewer than `agents.autopilot.reviewWip` (default 5) Autopilot agents waiting for the
  person (ready for review and not Verified or in the gate, gate failed or needs a person, a question,
  a permission);
- not paused (the status bar's Pause).

Each board records why it holds: `no_slot` (also the pace), `rate_limited`, `usage_ceiling`,
`daily_cap`, `review_wip`, `paused`, `nothing_eligible`, `untrusted`, `signed_out` (the account reported it is not signed in). Agents in `error` count toward the review limit, so a broken setup cannot use up the queue one start a minute.

**Our reading of rule 6.** A new start after a rate limit's reset (plus the margin) is not a retry of a
refused request: it is new work the person queued. oIDE still never resumes a rate-limited agent by
itself, and never retries in a loop: evaluation is event-driven (an agent's status or gate state, a
board change, plan usage or a rate limit, settings, trust) with a 60 second safety net and a wake-up
at the end of the pace or the margin. A failed start counts toward the pace.

**On or off is local.** Per board, on this machine, off by default, in oIDE's database (`ui_state`
`autopilot:state`), never read from `board.json` or `.oide/`: a pulled file must not start agents on
someone's plan. The limits are global settings only. Switching a board on is the user's IPC path
(`autopilot.setEnabled`), trusted projects only, a board with a queue column; the first time per board
main asks in a native dialog (the queue column, the mode, the limits, that it uses the plan, that only
cards the person moved into the queue start, that it runs only while oIDE is open). No MCP tool,
extension API or file can switch it on, pause or resume it, approve a card or raise a limit.

## Consequences

- With a board switched on, a person's drag into the queue starts work on their plan, within the limits.
- The approval covers the card's text, not its properties or comments; an agent's later comment
  reaches an Autopilot agent only through `board_read` (tool output, as any board text).
- A card whose start failed must be approved again; nothing retries it.
- Autopilot runs only while oIDE is open. Its state survives restarts; agents restored after a restart
  count against the slots, and cards linked to them never start again.
- Telemetry: `autopilot_toggled { enabled }`, `autopilot_start { outcome, reason? }` (a hold once per
  change of reason per board); never titles, ids or goals.

## Amendment (2026-12-01): Schedules, unattended starts by time

**Context.** Some work has no card because it comes back on its own: bump dependencies every Monday,
fix one lint rule a night, run the wiki lint weekly. This is a second departure from the brief (only
the user starts agents): an agent starts because a time came, not because someone clicked or approved
a card just now. The person's act is saving the schedule and switching it on.

**Decision.**
- A schedule is a saved Spawn (project, goal, CLI, account, model strategy, techniques, extensions,
  context, mode) plus a rule: daily at HH:MM, on chosen weekdays at HH:MM, or every N hours (N ≥ 1,
  counted from when it was saved or switched on). Local time. Stored in oIDE's database (`schedules`
  table, migration 7), never read from a repository or `.oide/`. Trusted projects only. **Never
  Bypass**: refused by the schema when saved, and again when run.
- `ScheduleService` (main) keeps one timer for the soonest due schedule, re-armed at least every minute.
  **Missed times are skipped, never caught up**: a time that passed while oIDE was closed, the computer
  asleep (Electron `powerMonitor`), or the wall clock jumped (it moved unlike the monotonic clock) is
  recorded as "Missed" and the schedule waits for its next time. Nothing ever starts at launch for a
  time before the launch.
- **One live run per schedule**: while the previous run's agent is on the Wall and not done or stopped
  (working, or waiting for the person, including Ready for review), the run is skipped with that reason.
- **The same governor as Autopilot**: Autopilot's account lines moved to `services/governor.ts`
  (`AccountGovernor`), one instance shared by both: a free slot and nobody queued on the account, not
  rate-limited (plus the two minute margin), not signed out, under `agents.autopilot.usageCeiling`. A
  due run the governor holds is looked at again on events and at most once a minute; 30 minutes after
  its time it is skipped with the reason. A skipped run stays skipped. Autopilot's pace, daily cap and
  review limit stay Autopilot's own.
- **One time, one start**: the next time is written before the agent is spawned, so a crash or a quit
  never starts the same time twice. A clock set back recomputes the next time from the last run's
  time, never before it.
- The start goes through `AgentsService.spawn` with `AgentSpec.schedule` (the schedule id), set by
  main only and refused from Spawn, agents and anywhere but `ScheduleService`; that path refuses
  untrusted projects, Bypass, attempts, attachments, artifact folders and the project folder. Such an
  agent cannot call `agents_start`. It still asks the person for permissions and questions.
- The user's IPC path only: `schedules.list`, `schedules.save`, `schedules.delete`,
  `schedules.setEnabled`, `schedules.runNow`, event `schedules.changed`. No MCP tool, extension API or
  file creates, changes or runs a schedule. The first schedule switched on, on a machine, asks in a
  native dialog (it uses the plan, it runs unattended in the chosen mode, it runs only while oIDE is
  open). Run now passes the same checks; it does not move the next time.

**Consequences.** Schedules run only while oIDE is open; for always-on, run oIDE in web mode on a
server ([web mode](../wiki/pages/web-mode.md)). Telemetry: `schedule_saved { rule }`,
`schedule_run { outcome, manual }`; never goals, projects or times.

## Amendment (2026-12-02): Budget per card, a timebox and a token cap

**Context.** The governor limits **starts** (slots, the usage ceiling, starts per day, the review limit).
Nothing limited what one started card uses: a builder that keeps failing its checks, a long
exploration, a reviewer per round and a cross-vendor reviewer all draw on the plan with no ceiling per
card. On a plan shared with the person's own work, one runaway card can use the window everyone needs.

**Decision.**
- Settings › Agents › Autopilot › Per card: `agents.autopilot.maxTokens` (default 2,000,000) and
  `agents.autopilot.maxHours` of working time (default 3). Global settings only, like the other limits;
  never read from a repository or `.oide/`.
- They apply to agents started by Autopilot (`spec.autopilot`) and by schedules (`spec.schedule`), and to
  agents started by hand only with `agents.autopilot.budgetHandStarted` on (off by default). Never to
  reviewers (their spend counts towards their builder), artifact agents, or agents started by agents.
- **Tokens** are the card's: the builder's (its subagents included) plus every reviewer's
  (`spec.reviewOf`, archived ones too), from `usage_samples` (`UsageRepo.cardTokens`). Input, output and
  cache writes; **cache reads are not counted**: they are most of a Claude Code session's token count
  (often over 90%) at a small part of the cost, so a cap that counted them would trip in minutes and
  say little about what the card used of the plan.
- **Working time** is time the builder or one of its reviewers spends `starting` or `running` a turn
  (a permission prompt, a question, review and the queue do not count), kept on the summary so it
  survives a restart.
- Checked when a turn of the builder or one of its reviewers ends (`result`). Over either limit, the
  current turn finishes (a request is never cut, hard rule 6), the verification gate stops (as a
  person's Pause stops it), and the builder is **paused** once it is between turns. It waits under Needs
  you with "Over its budget: 2.1M tokens / 3 h" (`AgentSummary.budget.over`), a warning toast and a
  desktop notification, and counts towards Autopilot's review limit.
- The hold is `budget.over`, whatever the agent's status: a turn can go over and end in an error, and
  the hold stays until a person continues the agent. A turn that ends while it holds (a path that went
  around it) pauses the agent again, with no new hit.
- **Continue** (the tile's Continue, Resume, a message, review feedback, Send the changes, or Ask to
  resolve from the window) gives it **one more whole budget from its spend at the hit**: limits =
  Settings × budgets + how far past them the card was at its hits (a turn is never cut, so it can end
  well past them). oIDE's own senders (PR fixes, keep-current, extensions, the gate) are refused while it
  holds, and PR auto-fix skips it, so nothing automated spends past the cap.
- A hit that stopped the gate on work submitted for review runs the gate again on that work after a
  plain Continue (Resume). A message is new work and takes over from the gate, as any message from the
  person does; that work is gated at its next submit.
- Spend so far shows on the Wall tile's "Started by Autopilot" / "Started by schedule" tooltip (a
  "Budget" badge for an agent started by hand with the option on), in the Focus header's tooltip, and in
  Review (Budget per card). Usage › Flow gains "Hit their budget": the
  cards that went over in the range (`budget_hit` flow event; migration 9 rebuilds `flow_events` for its
  CHECK).

**Consequences.** A runaway card costs at most about one budget before a person decides. The time cap is
checked only at turn ends, so one very long turn can pass it before the pause; that is the price of
never cutting a request. Telemetry: `autopilot_budget_hit { kind: tokens | time }`, setting keys
`agents.autopilot.maxTokens`, `maxHours`, `budgetHandStarted`; never the card, its tokens or its time.

## Amendment (2026-12-07): Fix main on its own

**Context.** The `main_failing` hold (verification.md › What main fails) stops every start of a project until
a person fixes main. With a full queue, that person is the line's bottleneck.

**Decision.**
- **Trigger.** When `BaseChecksService` records main failing (`onMainChanged`), for a project whose board has
  Autopilot on, with Fix main on its own on for it ([ADR 0037 amendment](0037-board-approvals-are-local-and-tied-to-the-card.md)),
  and no fixer card of the project open, oIDE adds one card, author `oide`, at the top of that board's queue
  (Priority P0 when the board has one): `Fix main: <check> fails on <sha7>`, with the failing checks and their
  commands, the commit, the merges since the check last passed (from git), the first 4 KB of the failing part of
  its output (`BaseChecksService` keeps it in memory for this card only), and the acceptance criteria "the failing
  checks pass on main; no other declared check breaks". Checks oIDE could not run on main (the machine, the
  setup) start nothing.
- **Dispatch.** The fixer starts before every other card and is the only card exempt from `main_failing`. Pause,
  the usage ceiling and the account lines (slot, rate limit, sign-in, pace) still apply; the daily cap and the
  review limit do not, and it is not counted in the starts of the day. One fixer per project at a time. Its goal
  is the card plus: the smallest change that makes the failing checks pass; no revert of other people's work
  unless nothing else can fix it, then revert the one merge that broke it and say so. It is marked
  `autopilot.mainFix` (set by main only), never Bypass.
- **Gate.** The full gate runs. Its failed checks are always its own (no base comparison), so it never ends
  `base-failing`: for this card the failing check must pass on its branch.
- **Landing.** The project's landing mode, with two exemptions for the fixer only: the forge's auto-merge is asked
  even while main's CI is red (`holdWhileMainRed`), and local landing merges it first. A project that lands through
  a person (Manual, or Pull request without auto-merge) leaves it Verified in In review: "Autopilot · <project>: main
  fails Build · fix waiting for you".
- **Resume.** A merge into main (local landing, the Merge button, a PR merged on the forge) has main fetched and
  looked at at once (`BaseChecksService.lookNow`); the hold ends, the card moves to Shipped, Autopilot starts the
  next card.
- **Failure.** Its gate failed after its rounds, its budget ran out, it errored or was discarded, or main still
  fails the same check after its fix landed: no second fixer for that failure (that tip). The hold stays, the card
  waits in In review with what the agent did, and the person is notified. A failure on a newer tip may start a new
  fixer once the person closed the failed one's card.
- **Status bar.** "Autopilot · <project>: main fails Build · fixing (agent)"; Open fixer in its popover opens the agent.

**Amendment 2026-12-07: the status bar names the board or project.** With Autopilot on for several boards, the
status bar's line said "Autopilot holding: main fails Build · 1 running · 15 waiting" without saying where, summed
every board, and used "waiting" for the opposite of the board's "waiting". It now always names its scope: the board
("Autopilot · Backlog · 1 running · 3 queued"), the number of boards ("Autopilot · 3 boards · …"), the project
whose main fails ("Autopilot · oide: main fails Build (2 boards) · fixing"), or "2 projects holding"; "queued"
counts startable cards. Clicking it opens a popover with every board by project: each held project's hold row
(Check main again and Open fixer for that project only) and each board's line and counts (opens the board). Pause
stays global, beside the line and in the popover's header ("Pauses every board"). `AutopilotBoardStatus` gains the
board's `title`, `projectId`, the next card's title and the queue column's name, so the popover needs no board.

**Consequences.** Main can heal without a person on projects that land on their own; a person still decides
everything that lands through them. A fixer that cannot fix main costs at most one budget per card per failing
tip. Telemetry: `main_fix { outcome: started | landed | failed | waiting_person }` and the setting key
`agents.autopilot.fixMain`; never the project, the check, the commit or the agent.

**Red CI on main (2026-12-07, same amendment).** GitHub CI on the default branch (`MainCiWatcher`, "Main stays
green") is the second "main is red" signal and goes through the same fixer: with the setting on and a board with
Autopilot on, a workflow that turns red adds `Fix main: <workflow> fails on <sha7>` at the top of the queue (the run,
its failing jobs, the merges since green, the first 4 KB of `gh run view --log-failed`) instead of the watcher's own
card in the first non-queue column, with the same approval, dispatch and landing exemptions. A run whose failed jobs
never ran (no runner) or were cancelled starts no fixer (the PR CI rule). One fixer for both signals: a fixer for the
same commit takes the other signal as a comment and ends only once neither is red. CI green again ends it (its card
to Shipped once it landed); red on a commit that has the landed fix fails it, with no second fixer. With the setting
off, the watcher's card as before. Telemetry: `main_fix` gains `source: checks | ci | both`.

**Amendment 2026-12-09: the governor's lines apply to each pool member.** Autopilot started every agent on the
CLI and account Spawn preselects. With `agents.autopilot.pool` and `pick` (`round_robin` or `least_usage`; the
default `spawn_default` keeps the old behaviour), the governor's account lines (rate limit and its margin, signed
out, usage ceiling, a free slot and nobody queued) and Autopilot's one-start-a-minute pace are checked for every
member of the effective pool, and a start goes to the member the pick chooses among those that do not hold; it
uses that member's CLI, account and Spawn's mode and model for that CLI. The board holds only when every member
holds, with one reason (the first of no slot, rate limited, usage ceiling, signed out that any member has). The
round-robin cursor is saved with the pace, before the spawn. Max running stays per account (ADR 0024), so a pool of
two accounts runs up to twice Max running; the daily cap, the review limit and Pause stay per board or global.
Schedules keep the account in their spec. The board's bar and the status bar's popover name the account of the
next start; telemetry adds `pick` and a pool size bucket to `autopilot_start`, never which accounts.

**Amendment 2026-12-10: Max running is one limit for the whole computer** ([ADR 0024 amendment](0024-max-running-per-account.md#amendment-2026-12-10-one-limit-for-the-whole-computer)).
The governor's slot line no longer counts per account: `no_slot` holds every start once the agents holding a running
slot on every account and CLI reach Max running, or while any agent is queued for one. A pool of two accounts with
Max running 5 therefore runs at most 5 agents, not 10, whatever the pick; a pool never walks past a full account onto
the next for a slot. Rate limit, signed out, usage ceiling and the one-start-a-minute pace stay per pool member.

## Amendment (2026-12-14): keep a running slot free for work in the gate

Finishing work waited behind starting work. When a builder submits, its turn ends and its slot frees; Autopilot
evaluated 250 ms later and started the next card in it. Minutes later the submission's checks ended and the gate needed
an agent turn (the reviewer, or the builder's fix), and by then every slot was held by a builder in a long turn. With a
full queue that happened at every gate step of every card.

Autopilot gains its own line, like the pace (`AccountGovernor` and Schedules do not change): `gate_reserve`. It counts
the live builders that take a running slot, are idle, and whose gate needs a turn that is not live yet: `checking` with
no reviewer of it on the Wall, `reviewing` while the reviewer is still being prepared (the gate publishes `reviewing`
before ReviewerService spawns it, so the slot must stay kept until it is on the Wall), or `fixing` until the builder's fix
turn resumes. A gate that waits for a machine retry or for a person to accept the checks list counts for nothing. Only while the reviewer is on and with Max running 3 or more,
`reserve = min(agents.autopilot.gateReserve, count)` (setting 0 to 4, default 1, local settings only), and a card
starts only while `maxRunning - runningCount() > reserve`. The fixer of a failing main starts past it; Pause and the
account lines still hold it. The batch planner does not count cards held by it as about to start; pre-warming counts
them like `no_slot`.

The line only holds starts back: Max running is never exceeded (hard rule 6). Its price is one builder fewer on a busy
board while something is being checked; raising Max running by one gives the same number of builders and a gate that
does not wait.

## Amendment (2026-12-15): the pace ends once the last start is running

The one-start-a-minute pace spaced good starts too: N free slots (a board switched on, a hold on main ending, Resume, a landing batch) took N − 1 minutes
to fill. The next start on an account may now go at the earlier of the last start plus `AUTOPILOT_PACE_MS` (60 s)
and `AUTOPILOT_PACE_RUNNING_MS` (10 s) after oIDE saw that start's agent reach `running` (its worktree, setup and
CLI are up, so the start worked). Which agent the last start was is kept in memory only. The full minute stays
after a spawn that failed, while that agent is `queued` or `starting`, when it ended in `error`, and after a
restart. A failed start still counts toward the full pace, so hard rule 6 holds; one start per evaluation and every
other governor line are unchanged. No new telemetry.

## Amendment (2026-12-21): approved cards are triaged before they start

[ADR 0057](0057-autopilot-triages-approved-cards-before-dispatch.md): with Settings › Agents › Autopilot › Triage
approved cards on (`agents.autopilot.triage`, the default), an approved card starts only after the board's triage
agent gave it the verdict `ready`; until then the board holds with `triaging`, and a `needs_person` verdict waits for
the person. The status counts `untriaged` and `needsPerson` cards. Off: dispatch as above.

## Amendment (2026-12-22): a project's own model for Autopilot's agents

"Spawn's defaults" tied unattended work to what Spawn preselects for the person: giving Autopilot's agents a cheaper or
a stronger model meant changing the default of every agent started by hand. `agents.autopilot.models[projectId]` now
holds an optional choice per agent CLI: `presetId` (a focus preset) or `model` (one Claude Code model and effort for
everything; it wins when both are set), and a model slug for `codex` and `antigravity`.

- It applies in `AutopilotService.startPlan`, after the pool picked the CLI and account, so it covers approved cards
  and the fixer of a failing main. A project that is not listed, or a CLI with no value, starts as before.
- Spawn, schedules, artifact agents, reviewers and triage keep reading the shared defaults. Triage also keeps picking its
  account from the project's own default model.
- A preset or a "Your models" entry that was deleted falls back to the project's default, never to Balanced.
- "Custom (last used)" is not offered: it changes with every Spawn, which is what this setting is there to avoid.
- Only the model changes: the mode is still the project's, capped at Auto, never Bypass.
- Local settings only, like the rest of `agents.autopilot`: nothing in `.oide/` or a board can set it, so a pulled file
  cannot raise what unattended work costs.

## Amendment (2026-12-22): the extensions Autopilot's agents may use

Spawn lets the person pick extensions for each agent; nobody is there to pick when Autopilot starts one, so its agents
got the tools of every extension on for the project. `agents.autopilot.extensions[projectId]` now holds an optional
allow list of extension ids.

- A project that is not listed starts as before: every extension on for it. A listed project's agents get only those
  ids, and `[]` means none. An extension installed or switched on later is not allowed until the person ticks it.
- `AutopilotService.startNext` passes the list with `AgentSpec.extensionsOnly`, so it covers approved cards and the fixer
  of a failing main, on every agent CLI. It is saved with the agent: a later change applies to the next start.
- It only narrows: a listed extension that is off for the project stays off. Custom MCP servers are not extensions and
  are not covered. Triage agents and reviewers already get no extension tools.
- Local settings only: nothing in `.oide/` or a board can set it, so a pulled file cannot widen what unattended agents
  reach.
