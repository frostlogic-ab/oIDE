# Usage screen

Opened by clicking **Tokens today** in the status bar (or *Go to Usage* in the command bar). Shows how
you work with oIDE over the **last 7 days, 30 days or year** (a segmented control above everything;
the range is a route param, `usage { range? }`, so Back returns to it; 7 days by default). It has no rail item and no design screen in
[raw/design](../raw/design/); it follows the [design system](design-system.md).

Code: `apps/desktop/src/renderer/src/screens/Usage/` (`index.tsx`, pure helpers in `model.ts`),
`apps/desktop/src/main/services/usage-stats.ts`, IPC `usage.stats { range }` → `UsageStats`
(`packages/protocol/src/usage.ts`).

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
