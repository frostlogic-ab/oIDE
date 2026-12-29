# Usage screen

Opened by clicking **Tokens today** in the status bar (or *Go to Usage* in the command bar). Shows how
you work with oIDE over the **last 7 days, 30 days or year** (a segmented control above everything;
the range is a route param, `usage { range? }`, so Back returns to it; 7 days by default). It has no rail item and no design screen in
[raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Usage/` (`index.tsx`, `SubscriptionChart.tsx`, `Readout.tsx`, pure helpers in `model.ts`),
`apps/desktop/src/main/services/usage-stats.ts` (and `usage-flow.ts` for Flow), IPC `usage.stats { range }` → `UsageStats`
(`packages/protocol/src/usage.ts`; its optional `flow` part is `UsageFlow`) and `usage.boardFlow { id }` → `BoardFlow`
(the board header line).

## What it shows

- **Tiles**: tokens (with the change against the same number of days before), agent sessions
  (subagents spawned), active days and the running streak, projects.
- **Tokens per day** and **Agent sessions per day** (per week for a year: 52 bars, the last ending
  today, the first also taking the odd 365th day). Two charts, never one with two axes. Single-hue accent columns, hover and keyboard focus
  show a tooltip; a screen-reader table carries every value.
- **By project**: sessions and tokens per project, most tokens first. The orchestrator belongs to none: its tokens are in the totals and models only. Tokens of agents whose project
  was removed (or samples with no agent) fold into one "Removed or unknown project" row.
- **Token mix**: input, output, cache read, cache write, and **Models** (tokens per model id as the
  CLI named it).
- **When you start sessions** (local hour) and **Sessions by weekday**.
- **How you work**: peak hour, busiest weekday, busiest day, longest streak, tokens per session,
  typical (median) session length start to end, share served from cache, share in worktrees, merged
  and discarded, parallel attempts, subagents per session. A fact is left out when the range has no
  data for it.
- **Per subscription**, under Tokens per day: one subscription's tokens per active hour against its quota burn
  per active hour, on one indexed chart ([below](#per-subscription)).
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
| **First-pass yield** | Share of gate ends in the range that were Verified with no send-back ("Verified in round 1"). Work that passed but touches paths that always need a person (ADR 0035) is never Verified, so it is gated but not first pass; so is a hand-over at round 0. | `gate_verified` with value 0 / every `gate_*` |
| **Fix rounds** | Every gate end by its send-backs: none, 1, 2, 3 or more (a hand-over after the bound counts its rounds). The "No send-back" row also holds hand-overs and needs-person ends at round 0, so it can be larger than the yield's numerator. | `gate_*` value |
| **Outcome** | Of the agents started in the range: merged, discarded, archived without a merge (done, or by hand), still open. (The "How you work" Merged fact counts agent rows; this counts agents with a flow trail.) | `started`, `merged`, `discarded`, `archived` |
| **Flaky checks** | Checks that failed, then passed when the verification gate ran them once more ([flaky checks](verification.md#flaky-checks-one-rerun-before-a-send-back)), in the range. Shown per week and per project, so a project sees its suite getting worse. Absent when there were none. | `checks_flaky` value |
| **Rounds on failures not caused by the branch** | Check failures main had too, which the gate kept from the agent (`base-failing`), and check-failure rounds the agent answered with no change ([not caused by this branch](verification.md#not-caused-by-this-branch-the-base-comparison)). Shown per week and per project. Absent when there were none. | `not_branch` events |
| **Hit their budget** | Cards (agents) that went over their [budget per card](autopilot.md#budget-per-card) in the range and were paused, each counted once. Shown only when there is one. | `budget_hit` |
| **Tokens per merged change** | Median tokens of each merged agent, subagents included, as `usage_samples` had them at the merge (stored on the `merged` event, so the 90-day sample retention does not lose it). | `merged` value |
| **Submit to checks done** | Median and 90th percentile from each submit to the end of the gate's checks run that answered it (alone or in a gate batch): how long work waits before its reviewer can start. Shown per project too, next to its landing time. | `submitted` → `checks_done` |
| **Check runs per submission** | Gate batches ([verification › Gate batches](verification.md#gate-batches)) that ended in the range: every check run they cost (the hunt for a culprit included, and one run alone per member of a batch that fell back) over the submissions they checked. Below 1.0, batching saved runs. A cancelled batch counts its runs but not its members (they are batched again). Per week and per project. | `gate_batch` `{ size, runs }` |
| **Gate batches that failed** | Of the gate batches that answered in the range (not cancelled, not fallen back): how many failed (culprit found, main failing too, or failing only together). Per week and per project. | `gate_batch` `outcome` |
| **Where the time went** | Per project with merges in the range: the mean lead time split by stage, from the card's approval (or the agent's start) to the merge ([below](#where-the-time-went)). Absent without merges. | every timed event of the merged agents |
| **Verified to merged** | Per project whose work the landing queue merged in the range: median and 90th percentile from the agent's first Verified to its merge (and push), and where that time went ([below](#verified-to-merged)). Absent without queue landings. | `merged` with a `landing` |

Charts: **Lead time per week** (median of that week's merges), **First-pass yield per week** and, when
the range had any, **Flaky checks per week** (a week with no gate end and no flaky check is "No data") and
**Rounds on failures not caused by the branch per week** (the same "No data" rule), and **Setup time per week**:
the time agents spent in their worktree setup that week (the sum of its `setup` events; `UsageFlowWeek.setup` also
keeps how many ran and their median; a week without one is "No data"; [agent-supervisor › Setup](agent-supervisor.md#lifecycle-and-queue)),
and, when the range had gate batches, **Check runs per submission per week** and **Gate batches that failed per week**
(a week without a batch, or without one that answered, is "No data"; `UsageFlowWeek.gateBatches`),
weeks starting Monday (the first one on the range's first day), drawn when the range has two or more
weeks and one has data. **By project** lists merges, median lead time and yield per project (and flaky
checks, rounds not the branch's, submit to checks done and gate batches ("0.6 runs each · 1 of 4 failed"), when the range had any) when more than one project has flow; a removed project folds into one row.

**What produced the gates.** Gate ends record the oIDE version that ran them and the checks list they used
([verification](verification.md#what-produced-the-verdict-producedby)). **By oIDE version** lists gated
submissions and first-pass yield per version, newest first ("Not recorded" for gate ends from before);
**By checks list** does the same per list ("Checks list a1b2c3"). An **oIDE version** select at the top of
the card (shown once a version is recorded) filters the whole Flow card to one version:
`usage.stats { range, oideVersion }` counts only the gate ends that version ran, and only the agents it
gated (their merges, waits and lead times), and says so under the select. The filter is not part of the
route; the version list always offers every version in the range.

### Where the time went

The whole lead time, the way Verified to merged splits a landing: to choose what to speed up next in the Autopilot
line, and to see whether a change helped. One row per project with merges in the range: "mean 6.5 h · 2 merged
cards", a bar split by stage (its accessible name lists every stage and its value) and each stage's mean per merged
card under it. The stages, in bar order (a stage nobody was in is left out):

- **Before the start**: the card approved → the agent's first run (`card_approved` → `started`; cards with an approval);
- **Setup**: its worktree setups (`setup`); **Waiting for a slot**: its waits for a Max running slot (`slot_wait`);
- **Working**: what is left of the lead time: the agent at work, and any time no event accounts for;
- **Checks**: each submit → its gate checks done (`submitted` → `checks_done`); **Review**: its reviews (`review_done`);
- **Waiting for you**: its waits for a person's answer (`asked`), and each gate end that needed a person
  (`gate_needs_person`, `gate_failed`) → the feedback or merge that answered it, whatever came between (a person who
  answers in the terminal and has the agent submit again is still counted until then; a later Verified's part is Landing);
- **Landing**: the first `gate_verified` → `merged` (the queue's own split is in Verified to merged below).

Each stage is a set of spans, cut to approval (or start) → merge; where two overlap, an instant counts once, for
the first of: landing, waiting for you, slot, setup, checks, review, before the start (a reviewer's wait for a slot
inside a review counts as waiting for a slot; a question after Verified as landing). So per card the stages add up
to its lead time, and their means to the mean lead time (not the median of **Lead time**). An agent merged before
these events existed has that time under Working, never a negative part. Means, not medians, so the parts add up.
Each stage keeps its colour; none of them is a status colour. From `UsageFlow.projects[].stages` (`stageNumbers` and
`stagesOf` in `usage-flow.ts`, `stageRows` in the screen's `model.ts`). Local only: nothing is sent but the page view.

### Verified to merged

The part of the lead time the landing queue owns ([verification](verification.md#landing-time)). One row per
project with queue landings in the range: "median 18m · 90th percentile 42m · 12 landings", a bar split by
state, each state with its mean per landing under it, and a line such as "Mostly checks: 14m of 18m on average
· 1.2 check runs each · Queue held: an unfinished merge or uncommitted files in the project folder 2m · Submit to checks
done: median 12m" (the last part from the project's `checkedMs`, when it has one). That hold text names both causes
because recorded `main_dirty` time also covers work git refused to land over uncommitted files. The states, in bar order (a state nobody was in
is left out): **Behind others** (`waiting`), **Queue held** (`holding`, by reason, Pause included), **Merging
main in** (`updating`), **Checks** (`checking`), **Merging**, **Pushing**, **Fixes and retries** (`out`: back
with the agent after failed checks or conflicts, or waiting to be tried again). The median and the 90th
percentile are of whole landings; the parts are means, so they add up to the mean and not to the median.
Each state keeps its colour whatever the range has; none of them is a status colour. Merges made with the
Merge button or through a pull request count in **By project** but have no breakdown here. From
`UsageFlow.projects[].landings` (`landingNumbers` in `usage-flow.ts`, `landingRows` in the screen's `model.ts`).

**Conflict hotspots · last 30 days** lists the files that conflicted most often when oIDE merged main
into an agent's branch (keep branches current, local landing) or a branch into main (at most 10, most
conflicts first), with how many of those oIDE resolved by keeping both sides
([ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-02-conflicts-where-both-sides-only-added-lines)):
a table everyone appends to, a registry, a changelog. Whatever the range; its own card when there is no
other flow. From `UsageStats.conflictHotspots` (`conflict-hotspots.ts`, kv `merge.conflictFiles`); local
only, never sent.

The **board header** (`BoardViewer`, at the right end of its status strip: [screen-artifacts › Header](screen-artifacts.md#header-artifactheadertsx))
shows one quiet line for the board's cards, "Last 30 days: 14
shipped · median 5 h from approval to merge" (`from start` when none had an approval, `from approval or
start` when some did), and nothing when none shipped. On a narrow header it gives way first, to an info
icon whose tooltip is the same line. It reloads when the board changes and when an
agent is archived.

Known limits: a pull request merged on GitHub counts from when oIDE noticed it (its next PR poll, or the
next launch), so lead and waiting times include that lag. An agent unarchived and merged again keeps
its first merge. Flow events have no retention window (they are a few small rows per agent).

### Where the flow comes from

Main writes `flow_events` ([storage](storage.md)) where it already reacts; only branch work counts
(reviewers, artifact agents, retrieval agents and agents working in the project folder are left out):

- `started`: the first summary that shows the agent starting or running (`AgentsService.onSummary`), once.
  An agent spawned before this run of oIDE (one already in flight when the build that records flow
  arrived, or resumed after a restart without a `started`) gets its spawn time instead.
- `submitted`: each `review-submitted` event (`AgentsService.onEvent`).
- `gate_verified` / `gate_needs_person` / `gate_failed` with the rounds, the oIDE version and the short
  checks-list hash (migration 10): when the [verification gate](verification.md) ends
  (`VerificationOptions.onEnded`; a cancelled gate records nothing).
- `feedback_sent`: the `review.sendFeedback` handler (the user's feedback; the gate's own send-back is not one).
- `pr_opened`: `GitService` created a pull request (Open PR, or landing on its own, ADR 0038; not one already open).
- `merged` (with the agent's tokens, and `landing` when the landing queue merged it, migration 12: `FlowRepo.setLanding`
  once the merge, and its push, are done) / `discarded` / `archived` (any other reason): the supervisor's `archived` event.
  Unarchiving deletes the agent's `discarded` / `archived` events (it is open again); a merge stays.
  A retrieval agent is left out by `AgentsService.excludeFromFlow`, which the retrieval service calls
  right after the spawn (deleting what its first summary may already have recorded).
- `card_started` and `card_approved` (the time a person approved the card, [ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md)):
  when an agent is linked to a card (Spawn from a card through `artifacts.boardApply`, or an agent's
  `start_agent` with a card), read before the board changes. Only an approval that still holds counts
  (not one marked changed since, ADR 0037). [Autopilot](autopilot.md), which spends the approval
  before starting the agent, reports the start and the approval time through its `onStarted`
  dependency (core wires it to `AgentsService.noteCardStarted`).
- Three waits inside a session (migration 16), each with its milliseconds in `value`, timed in memory by
  `FlowWaits` (`apps/desktop/src/main/services/flow-waits.ts`): a wait cut short by a restart is not written, and
  one under a second is not either.
  - `slot_wait`: the agent was `queued` for a Max running slot (a first start, a resume after a send-back),
    written when it leaves the queue (`AgentsService.onSummary`). A reviewer's wait is written on its builder.
  - `review_done`: a review of the agent ended, from `ReviewerService.start` (the first one, when a fallback review
    took over) to its verdict, or to its end without one; written on the builder from the reviewer's `onEnded`
    (core). A cancelled review is not written.
  - `asked`: the agent left `needs-permission` or `has-question`: how long it waited for a person's answer
    (`AgentsService.onSummary`).

  `usage.stats` returns, overall and per project, the count, the median and the total of each in the range
  (`slotWaitMs`, `reviewMs`, `askedMs`: `{ n, medianMs, totalMs }`, absent when none).
- `sent_back` (migration 18): the verification gate sent the work back to the agent and the send was delivered;
  `value` says which step did: 0 the checks (`sendBack`), 1 the reviewer (`sendBackReview`), 2 merge conflicts with
  main as a gated round (`fixing: 'conflicts'`: the pre-flight, or `conflictRound`). `VerificationService` calls its
  `onSentBack(agentId, from)` option once the send went through (a send that throws undoes the round and writes
  nothing); core wires it to `AgentsService.noteFlow`, so reviewers and artifact agents stay out. The `gate_*` value
  keeps the total rounds; these split them per step, for the Autopilot screen's loops. Usage › Flow ignores the kind.

Agents from before migration 6 have no trail; a merge without a `started` has no lead or working time.
**Local only**: no telemetry event carries any of these numbers; the `/usage` page view is all that is sent.

## Per subscription

Tokens against quota burn for one plan, per day (per week in the year view): is a subscription spending its
plan faster than its token use explains? IPC
`usage.subscriptions { range, key?, window? }` → `SubscriptionUsage` (`packages/protocol/src/usage.ts`), built in
`apps/desktop/src/main/services/usage-subscriptions.ts` (pure `buildSubscriptionUsage`, store reader
`usageSubscriptions`). The browser mock (`mockSubscriptionUsage`) has steady tokens and a burn jump after a reset.

- **Subscriptions** (`SubscriptionKey`): `claude:default`, `claude:acc-…` (a Claude Code account), `codex`, `antigravity`,
  the same mapping as the status bar's tokens per account (`UsageRepo.totalsByAccount`): an agent's `spec.accountId`
  or `default`, and the CLI's own sign-in for Codex and Antigravity agents. Listed: every configured Claude account
  (labels from Settings, `accountLabel`), then any other with tokens or plan readings in the range (a removed account
  under its id, Codex, Antigravity). Each lists the plan windows it has readings of in the range, longest first;
  Antigravity has none (its CLI reports no plan usage), so it gets tokens and no burn.
- **Defaults**: the subscription with the most tokens in the range; the window `seven_day` when it has one, else its
  longest (`five_hour`, `seven_day_opus`, Codex's `<minutes>m`). A window it lacks falls back to that default. A key
  oIDE knows nothing of gets empty buckets, not an error.
- **Buckets**: local days (real local midnights, so a DST change moves no edge) for 7 and 30 days; for the year,
  weeks from Monday over the **last 90 days only**: token samples are kept per agent (so per subscription) for 90
  days, then rolled up into `usage_daily` without one. The payload says where they start (`historyFrom`).
- **Active hours**: the hour slots (whole local hours, `UsageRepo.hourlyBySubscription(sinceTs, key)`) in the bucket
  with any tokens on that subscription. Every rate is the bucket's sum over its active hours, so a half-used day or a
  quiet day does not look cheap. **Tokens per hour** is input + output + cache read + cache creation over active hours;
  **cache read per hour** is the cache reads alone, so it never exceeds tokens per hour.
- **Burn per hour**: the window's readings from `plan_usage_samples` ([storage](storage.md)), oldest first, one from
  the day before the range included as a base. Each reading adds `max(0, uᵢ − uᵢ₋₁)`. When its reset time moved (by
  more than a minute) or its utilization dropped, the window was reset: it adds its whole `uᵢ`, counted from 0. The
  first reading has no base and adds 0. Each delta goes to the bucket of the later reading, ×100 (percentage points of
  the window), over the bucket's active hours. A bucket with no reading, or with readings but no active hour, has no
  `burnPerHour` (never 0).
- **Averages** over the range: summed tokens (cache reads) over summed active hours; burn over the active hours of the
  buckets that have burn. The chart divides by them to index both series to 100.
- **Resets**: the window's reset times (`resetsAt`) that fall in the range, one per reset.

### The card

`PerSubscription` in `index.tsx`, drawn by `SubscriptionChart.tsx` (hand-drawn SVG, no chart library), helpers in
`model.ts` (`subscriptionChart`, `indexed`, `indexAxisMax`, `lineSegments`, `resetPositions`, `planWindowName`, `tokensPerHourText`,
`burnText`, `subscriptionFootnote`, `windowKind`).

- **Controls**: a **Subscription** picker (the labels main sends: Settings › Accounts names, then Codex and
  Antigravity when present) and a **Plan window** picker (`Weekly`, `5-hour`, `Weekly Opus`, Codex's `10080m` and
  `300m` as `Weekly` and `5-hour`, anything else as the CLI named it), hidden when the subscription has no window.
  The card loads for the screen's range with main's defaults; a pick sends `key` (a new subscription drops the window
  back to its default) or `key` and `window`. While it loads, the previous chart stays dimmed (`aria-busy`), like the
  range switch.
- **One scale, no second axis**: every series is divided by its range average ×100, so 100 (a dashed line) is "as
  usual" for each. Both token series share the tokens average, so the cache-read bar is never taller than the total.
  The y axis runs 0 to a round number at or above the highest index (`indexAxisMax`: `niceMax` with finer steps, 1, 1.5,
  2, 2.5, 3, 4, 5, 6, 8 × 10^k, so a peak of 204 tops out at 250, not 500, and the bars keep their height), never
  below 100.
- **Marks**: per bucket a total tokens/h bar in an accent tint, and in front of it a narrower cache-read bar in the
  accent (a 2px panel ring between them): the tint showing above it is the non-cache tokens. The burn line is the
  status red, 2px, with dots, joined only across consecutive buckets with a reading (`lineSegments`); a bucket
  without one is a gap, never 0. A small tick and "Reset" mark each window reset, placed inside its bucket by time.
- **Labels** carry the real values: tokens/h in the cache-read bar's foot, dark on the accent (`14.2M tok/h`, on two
  lines in the year's narrower weeks, left out where the bar is too small), and burn above the dot (`0.85%/h`, text
  ink with a panel halo); only when a column is wide enough (7 days and the year's weeks; in 30 days the tooltip and
  table carry them). Hover or keyboard focus on a column shows a tooltip with all its values and active
  hours.
- **Legend** (total, cache read, `<Window> quota burn per hour`, the range average) and a **footnote** with the
  averages (`index: range average = 100; tokens 15.3M/h, burn 0.69%/h`), plus "Per-subscription history covers the
  last 90 days" in the year view.
- **States**: no tokens in the range → an empty state; Antigravity → "Antigravity does not report its quota: tokens
  only" and bars only; no bucket with burn → "No quota readings in this range".
- **Accessibility**: a screen-reader table of every bucket (period, active hours, total, cache read, burn), labelled
  pickers, each column focusable with an `aria-label` of its values.

Local only, like the rest of the screen: no event carries these numbers. Picking a subscription or window sends
`usage_subscription_chart` (provider, the window's kind, the range; never which one) when usage analytics is on
([telemetry](telemetry.md)).

## Where the numbers come from

Everything is local, from oIDE's own [storage](storage.md); nothing is asked of Anthropic and nothing
is sent anywhere (only the `/usage` pageview and, on a Per subscription pick, `usage_subscription_chart` without
any number, if telemetry is on; see [telemetry](telemetry.md)).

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
Such a table is hidden by an `sr-only` box around it, not by the class on the `<table>`: a table ignores the 1px width
and would make the page scroll sideways on a phone.

## On a phone

In a window narrower than 700px ([phone](phone.md)) everything is one column and nothing scrolls sideways. With a mouse at
1280px nothing differs.

- **Reading a bar** (`Readout.tsx`, `useTapToRead`; under a finger in any window, `touch:`): there is no tooltip. A tap on or near a
  bar puts its numbers in a line under the chart, and they stay until another tap. A day of 30 is about 9px wide, so the
  line has arrows (44px) to the previous and the next bar. The nearest bar counts, also for a tap on the labels or the axis.
  The same day stays picked when the numbers load again. Keyboard focus, and a mouse in a narrow window, pick a bar too.
- **Labels are 11px or more and never touch.** `fitLabels` (`model.ts`) shows every x label, or every 2nd, 3rd, … counted from
  the last, by an estimate of their width, and keeps the first and last inside the chart.
- **Per subscription** is drawn for the width it has (`useWidth`), so one unit of the drawing is one pixel. The values in and
  above the bars show only where a column is 60px wide or more, so not on a phone held upright: the line under the chart has
  them. Every reset keeps its line; `fitResets` leaves out the word "Reset" where another line or word is in its way (a 5-hour
  window resets many times), so the legend names the lines too.
- **Lists are blocks** (`MeterList`): the name on its own line, the meter, then the values, which wrap. **By project** has tokens,
  share of all tokens, then sessions. Flow's By project has all of its up to seven values; one without data keeps its name
  ("Flaky checks: —"), as no column head says what it is.
- **Nothing is only in a `title`**: tile details, project names and file paths wrap instead of ending in an ellipsis (`WRAP`).
- **Pickers** (subscription, plan window, oIDE version) share the width with their labels and are 44px high under a finger.

`phone-usage.spec.ts` measures every chart label at 390 and 360px for each range, reads all 30 days by touch and takes the
pictures; its numbers are `e2e/usage-data.ts`'s, the browser mock's with long names.
