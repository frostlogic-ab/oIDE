# Claude Code accounts

Run agents on more than one Claude plan from one oIDE window, for example a work Team seat and a
personal Max plan. Decision: [ADR 0021](../../adr/0021-several-claude-code-accounts.md).

## How it works

An account is a `CLAUDE_CONFIG_DIR`. The CLI keeps its sign-in, its user settings and its session
transcripts there. oIDE only chooses the folder and never reads what the CLI writes in it
([constraints](constraints.md), rule 3).

| Account | Folder | Where it is set |
| --- | --- | --- |
| Default (the CLI's own) | whatever the user's env says (`~/.claude` unless `CLAUDE_CONFIG_DIR` is set) | nothing: `allowListEnv` passes the user's value through |
| Extra (`acc-<hex>`) | `<userData>/claude-accounts/<id>/` | `AccountsService.configDir(id)` in main, made from the id; no path crosses IPC |

- **Settings:** `settings.accounts` = `{ defaultLabel, list: [{ id, label }], spawnDefault? }`
  ([protocol](protocol.md), `packages/protocol/src/accounts.ts`). At most 16 extra accounts.
- **Spec:** `AgentSpec.accountId` (unset = default). It is fixed for the agent's life: its session
  is in that account's folder, so a resume must use the same one.
- **Default for new agents** (`spawnDefault`): Spawn preselects it, and agents main starts for the user
  run on it too: Autopilot's Claude Code starts (from its pool), and the **Combine diverged** and
  **Reconcile** agents of [source control](screen-source-control.md) (`git.resolveDiverged`, `git.reconcile`
  in `handlers/git.ts`). An account that was removed, or a custom-model lead (no Claude plan), means no
  `accountId`: the CLI's own account.
- **Launch:** `SettingsProvider.accountConfigDir(id)` → `LaunchContext.claudeConfigDir` →
  `buildLaunch` sets `env.CLAUDE_CONFIG_DIR` after extension env, so an extension cannot pick another
  sign-in ([agent-supervisor](agent-supervisor.md)). A removed account fails spawn and resume with a
  clear error and never falls back to the default sign-in.
- **Sign-in:** "Sign in" opens the sign-in dialog (`components/terminal/SignInDialog.tsx`, mounted
  in the app frame). Its xterm calls `accounts.openSignIn { id, cols, rows }` (or `cli.openSignIn`
  for the status bar and the Claude Code card), which starts the user's `claude` in a pty with the
  account's `CLAUDE_CONFIG_DIR` in the env. The user signs in there through Anthropic's own flow
  (`/login` if `claude` does not ask). Closing the dialog kills the pty and re-runs `cli.detect` and
  `accounts.usage`. Before this dialog the pty was started with no view, so nothing showed it.
- **Remove:** `accounts.remove` forgets the account. It is refused while agents on the Wall use it.
  The folder stays on disk, because oIDE never deletes credentials. The dialog suggests `/logout` in
  its terminal first.

## Usage and sign-in per account

`AccountsService` (`apps/desktop/src/main/services/accounts.ts`) is fed from the agents service's
event sink with the agent's account:

| Event | Effect |
| --- | --- |
| `init` | signed in: yes |
| `error` with `code: 'auth'` | signed in: no |
| `plan-usage` | replaces that window's `{ status, utilization?, resetsAt?, seenAt }`; an `allowed*` status clears the rate limit |
| `rate-limit` | `rateLimitedUntil` = the CLI's reset time |
| `usage` | refreshes tokens today (throttled to one push per 2 s) |

State is persisted in `ui_state` under `accounts:usage`. It is pushed as `accounts.usage` and can be
read with the `accounts.usage` command. Every `plan-usage` reading with a utilization is also kept in the
plan-usage history (`plan_usage_samples`, keyed `claude:<account>`, one row per window; a repeat within 10 minutes
is skipped; kept 90 days; see [storage](storage.md)), so quota burn per hour can be worked out. Codex readings go
there too, keyed `codex`. Tokens today per account come from
`UsageRepo.totalsByAccount` (`usage_samples` joined to `agents.spec.accountId`). The default
account's sign-in still also updates `CliInfo.signedIn` (the status bar's "Sign in to Claude Code
CLI"). Agents on extra accounts no longer change it.

### What the CLI status says before a sign-in is known

The CLI's own sign-in is the default account's, and it is stored once, in `accounts:usage`. At launch `CliService` starts
`CliInfo.signedIn` from that value (`storedSignIn` in `accounts.ts`), a `yes` and a `no` alike, so the status card and the
default account's row say the same after a restart; an extra account's value never counts. It is `unknown` while nothing is
stored. A stored `no` therefore still stops Spawn after a restart, as it holds Autopilot, until Check again or Sign in.
While oIDE runs, both services follow the same agent events.

oIDE learns the sign-in for Claude Code only from agents on the
default account (`init` is yes, an auth error is no): finding the CLI runs `--version` and `--help`, which say
nothing about a sign-in. So "found" is not "connected". `cliHealth`, `agyHealth` and `codexHealth` (`stores/cli.ts`)
keep them apart, for the Agent CLIs chip and popover ([desktop-shell](desktop-shell.md)) and the status cards in
[Settings](screen-settings.md):

| `signedIn` | Chip and popover | Settings card |
| --- | --- | --- |
| `yes` | green dot, "Connected" | green, "CLI found and signed in" |
| `unknown`, a check runs (`checking` in the CLI's store) | neutral dot, "Checking sign-in…" | neutral, "CLI found, checking sign-in…" |
| `unknown`, no answer | neutral dot, "Sign-in not checked" | neutral, "CLI found, sign-in not checked" |
| `no` | amber dot, "Signed out", with Sign in | amber, "CLI found, not signed in", with Sign in |

An untested version, a used-up quota and a reached limit still show first. Main pushes `cli.changed` (or
`providers.cliChanged`) when an agent or the CLI reports, so the state changes without a reload. Unknown is not a
problem: it shows no warn chip, and nothing that starts agents (Spawn, Autopilot's governor, the reviewer) holds on
it; they hold only on `no`. Codex usually answers at launch (`codex login status`); Antigravity, like Claude Code,
only once an agent runs. Opening a sign-in sets `no` back to `unknown` (`CliService.signInStarted` for the CLI's own,
`accounts.signInStarted` per account), as [Spawn](screen-spawn.md#when-the-chosen-cli-cannot-run) starts nothing on `no`.

A check the person asks for does the same: closing the sign-in dialog and **Check again** in Settings run
`providers.detect` with `refresh`, which calls `recheck()` of that CLI's service (`no` becomes `unknown`, then it
detects) and, for Claude Code, also clears the default account's `no` in `AccountsService`. An auth error during or after
it shows "Signed out" again, and a `yes` stays. Plain detection (`cli.detect`: a window loads, the CLI path changes, the
"not installed" notice looks again) keeps a `no`. Closing the dialog of an extra account runs only that, since its
sign-in says nothing about the CLI's own.

Numbers come only from the CLI's `rate_limit_event` ([ADR 0007](../../adr/0007-plan-usage-meters-from-rate-limit-events.md)).
Each event names one window (`rateLimitType`) but carries every window the CLI knows in
`unifiedWindows` (`five_hour` and `seven_day`, sometimes `seven_day_overage_included` or a per-model
week), each with its own utilization, reset time and status. The parser turns each into its own
`plan-usage` event, so an account keeps the session and the week side by side.
An account with no agent running keeps its last values, shown with their age, and a window whose
reset time has passed is hidden (`liveWindows`). oIDE has no other source: no API call, no probe prompt.

## UI

- **Settings › Claude Code › Accounts** ([screen-settings](screen-settings.md)), in
  `screens/Settings/AccountsList.tsx`. Each row has the name (renamed on blur), sign-in state, a
  "Default for new agents" radio, Sign in (or Sign in again) and Remove (extra accounts only).
  "+ Add account" asks for a name, then opens the sign-in dialog.
- **Spawn** ([screen-spawn](screen-spawn.md)): an **Account** select below Project and Work in. It
  shows only with two or more accounts and not when the lead is a custom model. Options read
  `Work · Session 42% · Week 30%`, `Client (not signed in)` (disabled) or `Personal · rate limited`
  (`accountOptions` in `spawnModel.ts`). The hint below it gives the picked account's reset times
  ("Session resets 16:00 · Week resets Mon 7 Dec, 09:00", `accountResetHint`). The first pick is
  `spawnDefault` while it exists.
- **Agents oIDE starts from an artifact** (no Account select): a new conversation in an artifact's Agent
  panel, Plan with an agent…, Export video… and a design's retrieval start on "Default for new agents"
  too. `agentDefaults` in `core.ts` returns its `accountId` (`newAgentAccountId` in `accounts.ts`: none for
  the default account, a removed one, Codex, Antigravity or a custom-model lead) and `ArtifactAgentService`
  (`start`, `plan`), `ArtifactVideoExportService` and `ArtifactRetrievalService` put it on the spec; an Agent
  panel start on another CLI, or on a custom model picked there, takes none. A conversation already on an
  artifact keeps its account on resume. Autopilot (its pool), agents started by agents (the parent's account)
  and the reviewer (the builder's) choose their own account and ignore it.
- **Status bar** (`components/frame/AccountsUsage.tsx`):
  - One account: the default account's Session and Week meters (`AccountChip` with `label={false}`,
    clicking opens Usage), and the status bar's own rate-limit notice. Before main has any window it
    falls back to the newest agent `planUsage` (`PlanUsageMeter`).
  - Two accounts: a chip each, with the label and a Session and a Week meter with their
    percentages (`meterWindows` in `lib/planWindows.ts`: session and week when reported, plus a
    per-model or overage week when it is closer to its limit than both, else the window closest
    to its limit). A rate-limited account shows an amber "resets 14:00". An account
    with no data shows "—".
  - Hovering (or focusing) a meter lists every live window with its percentage and reset time,
    clock and countdown ("Weekly limit: 30% · resets Mon 7 Dec, 09:00 (in 6 d 18 h)"), when it was
    seen, and tokens today. Status-bar tooltips are portalled: the bar clips its overflow, so a
    plain CSS tooltip above it would never show.
  - Three or more: one **Accounts** button showing the closest account to a limit, which opens a
    popover with a row per account (windows, reset times, tokens today, sign-in) and "Manage accounts".

## Rules

- The user picks the account. oIDE never moves an agent to another account, never picks the
  least-used account by itself, and never retries a rate-limited agent elsewhere ([constraints](constraints.md), rule 6).
  Autopilot picks among accounts only from the pool the person chose, in the way they chose (round robin or least
  usage), and only for a new start: [autopilot › Which account a start uses](autopilot.md#which-account-a-start-uses).
  Each account in the pool keeps its own governor lines (rate limit, sign-in, usage ceiling, pace).
- "Max running" is one limit for the whole computer ([ADR 0024 amendment 2026-12-10](../../adr/0024-max-running-per-account.md#amendment-2026-12-10-one-limit-for-the-whole-computer)):
  two accounts with Max running 3 run at most 3 agents together, whichever accounts they use. Agents on every
  Claude Code account, Codex and Antigravity count toward it; the queue is first come, first served.
  Antigravity agents ([antigravity](antigravity.md)) are not on a Claude Code account: they share one more pool,
  the Antigravity sign-in, and their tokens are not counted on any Claude Code account (`totalsByAccount`).
- Telemetry: `agent_spawned.other_account` only ([telemetry](telemetry.md)). Labels, ids and folders are never sent.

## Not done yet

- A per-project default account. It would be personal, so it would go in the local store, not
  `.oide/config.json`.
- An account badge on Wall tiles and in Focus.
- A per-account split on the Usage screen ([screen-usage](screen-usage.md)).
- Checking on macOS that each folder gets its own keychain entry ([open-questions](open-questions.md), question 19).
