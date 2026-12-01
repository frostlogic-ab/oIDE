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

**The start is an ordinary agent, marked.** Spawn's defaults (the project's model strategy, techniques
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
