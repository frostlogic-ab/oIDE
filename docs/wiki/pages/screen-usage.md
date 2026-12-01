# Usage screen

Opened by clicking **Tokens today** in the status bar (or *Go to Usage* in the command bar). Shows how
you work with oIDE over the **last 7 days, 30 days or year** (a segmented control above everything;
the range is a route param, `usage { range? }`, so Back returns to it; 7 days by default). It has no rail item and no design screen in
[raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Usage/` (`index.tsx`, pure helpers in `model.ts`),
`apps/desktop/src/main/services/usage-stats.ts` (and `usage-flow.ts` for Flow), IPC `usage.stats { range }` → `UsageStats`
(`packages/protocol/src/usage.ts`; its optional `flow` part is `UsageFlow`) and `usage.boardFlow { id }` → `BoardFlow`
(the board header line).

## What it shows

- **Tiles**: tokens (with the change against the same number of days before), agent sessions
  (subagents spawned), active days and the running streak, projects.
- **Tokens per day** and **Agent sessions per day** (per week for a year: 52 bars, the last ending
  today, the first also taking the odd 365th day). Two charts, never one with two axes. Single-hue accent columns, hover and keyboard focus
  show a tooltip; a screen-reader table carries every value.
- **By project**: sessions and tokens per project, most tokens first. Tokens of agents whose project
  was removed (or samples with no agent) fold into one "Removed or unknown project" row.
- **Token mix**: input, output, cache read, cache write, and **Models** (tokens per model id as the
  CLI named it).
- **When you start sessions** (local hour) and **Sessions by weekday**.
- **How you work**: peak hour, busiest weekday, busiest day, longest streak, tokens per session,
  typical (median) session length start to end, share served from cache, share in worktrees, merged
  and discarded, parallel attempts, subagents per session. A fact is left out when the range has no
  data for it.
- **Flow**: what came out of the agents' work, not what they consumed (below). Shown whenever the range
  has any flow, even with no sessions started in it (a merge can land after its agent started).

## Flow

Numbers about the line from a person's approval (or an agent's start) to a merge, as tiles, two weekly
charts, the fix rounds and a per-project table. Each is left out when the range has no data for it (no
empty tiles); a week without data reads "No data" in its chart and its table, never 0.

| Number | Meaning | From |
| --- | --- | --- |
| **Lead time** | Median and 90th percentile of card approved → merged, of the merges in the range. Without a card approval: agent started → merged. The tile says which (`approval`, `start`, or `approval or start`). | `card_approved` / `started` → `merged` |
| **Working time** | Median of started → the last submit before the merge. | `started` → last `submitted` |
| **Waiting for you** | Median of the waits that ended in the range: ready for a person (a submit, or the gate's end after it) → the person's feedback or the merge. This is the number that says whether the person is the bottleneck. | `submitted` / `gate_*` → `feedback_sent` / `merged` |
| **First-pass yield** | Share of gate ends in the range that were Verified with no send-back ("Verified in round 1"). Work that passed but needs a person (ADR 0035) counts as passed. | `gate_verified` with value 0 / every `gate_verified` and `gate_failed` |
| **Fix rounds** | Gate ends by send-backs: Verified first time, 1, 2, 3 or more (a hand-over after the bound counts its rounds). | `gate_*` value |
| **Outcome** | Of the agents started in the range: merged, discarded, still open. (The "How you work" Merged fact counts agent rows; this counts agents with a flow trail.) | `started`, `merged`, `discarded` |
| **Tokens per merged change** | Median tokens of each merged agent, subagents included, as `usage_samples` had them at the merge (stored on the `merged` event, so the 90-day sample retention does not lose it). | `merged` value |

Charts: **Lead time per week** (median of that week's merges) and **First-pass yield per week**, weeks
starting Monday (the first one on the range's first day), drawn when the range has two or more weeks and
one has data. **By project** lists merges, median lead time and yield per project when more than one
project has flow; a removed project folds into one row.

The **board header** (`BoardViewer`) shows one quiet line for the board's cards, "Last 30 days: 14
shipped · median 5 h from approval to merge" (`from start` when not every merge had an approval), and
nothing when none shipped.

### Where the flow comes from

Main writes `flow_events` ([storage](storage.md)) where it already reacts; only branch work counts
(reviewer and artifact agents are left out):

- `started`: the first summary that shows the agent starting or running (`AgentsService.onSummary`), once.
- `submitted`: each `review-submitted` event (`AgentsService.onEvent`).
- `gate_verified` / `gate_failed` with the rounds: when the [verification gate](verification.md) ends
  (`VerificationOptions.onEnded`; a cancelled gate records nothing).
- `feedback_sent`: the `review.sendFeedback` handler (the user's feedback; the gate's own send-back is not one).
- `pr_opened`: `git.openPr` when it opened a new pull request.
- `merged` (with the agent's tokens) / `discarded`: the supervisor's `archived` event with that reason.
- `card_started` and `card_approved` (the time a person approved the card, [ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md)):
  when an agent is linked to a card (Spawn from a card through `artifacts.boardApply`, or an agent's
  `start_agent` with a card), read before the board changes. Autopilot, which spends the approval
  before starting the agent, passes the approval time to `AgentsService.noteCardStarted` itself.

Agents from before migration 6 have no trail; a merge without a `started` has no lead or working time.
**Local only**: no telemetry event carries any of these numbers; the `/usage` page view is all that is sent.

## Where the numbers come from

Everything is local, from oIDE's own [storage](storage.md); nothing is asked of Anthropic and nothing
is sent anywhere (only the `/usage` pageview, if telemetry is on; see [telemetry](telemetry.md)).

- **Tokens** are the `usage_samples` the CLI's usage events produce (input + output + cache read +
  cache creation, the same sum as *Tokens today*). Each API request counts once: the CLI repeats a
  message's usage on every content block (thinking, text, each tool call), and the driver's
  `UsageLedger` (`packages/agent-core/src/usage-ledger.ts`) passes only the first per message id. The
  per-message output is the count from the start of the message, so after each turn's `result` the
  ledger adds what the lead's messages left out (a `totalsOnly` usage event); subagent output stays
  undercounted, as the CLI reports no per-subagent totals.
- **Cache read is most of it, and that is real.** Every API request re-sends the whole conversation
  (system prompt, tools, CLAUDE.md, every message and tool result so far), and Claude Code serves
  nearly all of it from the prompt cache. A session of 200 requests at 100k context reads ~20M cached
  tokens while writing maybe 100k output, so 95%+ cache read is normal. Cache reads are also far
  cheaper than fresh input.
- Bug fixed 2026-12-01 ("98% cache read with 150 sessions"): the store, the account meter and telemetry
  added every repeated usage line, so each request counted two to four times (the agent tile's meter
  already deduplicated). Samples recorded before the fix stay inflated. Samples are kept 90 days; at startup older ones
  are summed into `usage_daily` (one row per local day, project and model) before they are deleted,
  so the year view stays complete. Data from before this rollup existed (older than 90 days at the
  time) is already gone.
- **Sessions** are `agents` rows by `created_at`, so archived agents count; deleted agents do not.
- **Days** are local calendar days. The rollup uses the UTC offset at the time it runs, so a day
  next to a daylight-saving change can be off by an hour at its edges.

## Layout

The page scrolls inside its own scroller, under the header and above the status bar. That scroller
is `relative` because the screen-reader-only heading and chart/meter tables are absolutely
positioned: without a positioned ancestor inside it they escaped, stretched the document past the
window and scrolled the whole app instead of the page. The app frame (`AppFrame`) is `relative` too,
so an escaped absolute element on any screen is clipped by the frame rather than scrolling the window.
