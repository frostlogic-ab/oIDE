# Storage (`packages/store`)

Everything oIDE persists: one SQLite database per install, the `.oide/` folder per project, and
the secret store. Source: [../raw/build-brief.md](../raw/build-brief.md), "Data and storage";
decision [ADR 0001](../../adr/0001-node-sqlite-instead-of-better-sqlite3.md). Related:
[artifacts.md](artifacts.md), [protocol.md](protocol.md), [git-worktrees.md](git-worktrees.md),
and the Security and Settings screen pages once written.

## Database

- `openDatabase(file, { migrations?, backupDir?, keepBackups=3 })` → `Database { db, file, version,
  backupPath?, backup(tag), transaction(fn), close() }`. `node:sqlite` `DatabaseSync`, `PRAGMA foreign_keys=ON`,
  `busy_timeout=5000`, WAL + `synchronous=NORMAL` on disk. `':memory:'` for tests.
- Migrations: numbered, in `src/migrations.ts`, append-only, each in its own transaction, recorded
  in `schema_migrations`. Before any pending migration runs on an existing database, a consistent
  copy is taken with `VACUUM INTO <file>.v<old>.<ts>.bak` (last 3 kept). A database newer than the
  build is refused. `backup(tag)` takes such a copy at any time, as `<file>.<tag>-<ts>.bak`, which is never pruned
  ([removing the Vault](vault.md#removing-it)). `transaction()` nests with savepoints.
- `openStore(file)` / `createStore(database)` → `Store { database, projects, agents, subagents,
  events, usage, review, ui, extensions, customServers, settings, vault, close() }` (`close` also locks the Vault). Main opens
  `<userData>/oide.db` once at startup.
- Every row read back is validated with the protocol Zod schemas (or the store's own for
  store-only shapes). Events that no longer validate read back as `{ type: 'unknown', rawType }`
  so a timeline never breaks.

## Tables (migration 1, plus 2: `review_comments.side`, 3: archived agents, 4: daily usage rollup, 5: reviewer comments, 6: flow events, 7: schedules, 8: `checks_flaky` flow events, 12: `flow_events.landing`, 14: `checks_done` and `gate_batch` flow events with `flow_events.gate_batch`, 16: `slot_wait`, `review_done` and `asked` flow events, 17: plan usage samples, 18: `sent_back` flow events, 19: `flow_events.dispatch`, 20: the Vault's tables, 21: push devices, 22: the Vault's open requests, 25: held messages, 26: the orchestrator's home, 27: goal attachments)

| Table | Contents | Repository |
| --- | --- | --- |
| `projects` | id, name, path, `path_key` (case-folded, unique), trusted, created/last opened | `ProjectsRepo`: `open(path)` (idempotent per folder), `get`, `byPath`, `list`, `setTrusted`, `rename`, `remove` (cascades). One reserved row, `oide-orchestrator`, is the [orchestrator's home](orchestrator.md#its-home): only `orchestratorHome(path)` makes and returns it, every other method leaves it out. SQL that reads `projects` elsewhere must leave it out too. Migration 26 moved the orchestrators of older databases to it |
| `agents` | spec JSON (`AgentSpec`), status, branch, worktree path, base ref, CLI session id, attempt group, latest `AgentSummary` JSON, timestamps | `AgentsRepo`: `insert`, `get`, `list({ projectId, statuses, attemptGroup })`, `update`, `saveSummary`, `summaries`, `remove`, `sessionsSince(ts)` (light rows for Usage; index `agents_created`, migration 4); record type `AgentRecord` |
| `held_messages` | messages that wait for an agent to start (migration 25): `agent_id` (key, cascade on agent delete), `data` = JSON array of `UserMessage`, oldest first; no row when none wait ([agent-supervisor](agent-supervisor.md)) | `AgentsRepo.saveHeld`, `held` |
| `goal_attachments` | what was attached to the goal of an agent that has not started (migration 27): `agent_id` (key, cascade on agent delete), `data` = JSON array of `MessageAttachment` (images inline), `picked` = JSON array of the path keys main may copy into its folder; no row once the goal was sent ([agent-supervisor](agent-supervisor.md)) | `AgentsRepo.saveGoalAttachments`, `goalAttachments` |
| `subagents` | per agent + Task id: status, tier, model, times, `SubagentInfo` JSON | `SubagentsRepo`: `upsert`, `list`, `get`, `activeCount`, `countSince(ts)` |
| `events` | agent_id, seq (PK with agent_id), type, ts, normalized `AgentEvent` JSON, raw CLI JSON | `EventsRepo` (below) |
| `event_summaries` | compacted ranges: seq/ts range, counts by type, tools used, tokens, last text/result | `EventsRepo.summaries` |
| `usage_samples` | agent, subagent, ts, model, input/output/cache tokens (kept 90 days) | `UsageRepo`: `add`, `totals({ since, agentId })`, `bySubagent`, `deleteOlderThan`, `compactOlderThan(ts)` (rolls up into `usage_daily`, then deletes), `daily({ sinceDay })` (samples + rollup per local day, project, model), `hourlyBySubscription(sinceTs, key)` (tokens per local hour slot of one subscription, [Usage › Per subscription](screen-usage.md#per-subscription)) |
| `usage_daily` | per local day number, project id and model (`''` = unknown): summed tokens of samples past retention (migration 4) | `UsageRepo.compactOlderThan`, `UsageRepo.daily`; feeds [screen-usage](screen-usage.md) |
| `plan_usage_samples` | the history of plan-window readings (migration 17): `ts`, `subscription` (Autopilot's `poolMemberKey`: `claude:default`, `claude:acc-…`, `codex`; Antigravity reports none), `window` (`five_hour`, `seven_day`, Codex's `<minutes>m`), `utilization` (0..1, up to 10), `resets_at`; index `(subscription, window, ts)`. Written by `AccountsService` (Claude Code accounts, only readings with a utilization) and the agents service (Codex); quota burn per hour is worked out from it. Readings only: no agent ids, no paths. Kept 90 days (`compactStoreHistory` at start-up, `services/store-compaction.ts`). Local only, never sent | `PlanUsageRepo` (`store.planUsage`): `add({ ts, subscription, window, utilization, resetsAt? })` (skips a reading equal to the last one of its subscription and window, same utilization and reset, within 10 minutes; returns whether it wrote), `since(ts, { subscription?, window? })` (oldest first), `deleteOlderThan(ts)` |
| `review_comments`, `review_viewed` | Review threads and Viewed checkboxes; `side` (`old` for a removed line, `new` default; migration 2); `author` (`user` default, or `reviewer`) and `severity` (`blocker` / `major` / `minor`, null for a user's comment; migration 5, [ADR 0034](../../adr/0034-reviewer-agents.md)) | `ReviewRepo`: `comments`, `addComment({ …, side?, author?, severity? })`, `addReviewerComments(agentId, findings)` (a reviewer's findings in one transaction, [verification](verification.md)), `updateComment` (unsent and not a reviewer's), `deleteComment`, `takeUnsent` (marks sent atomically), `viewed`, `setViewed` |
| `flow_events` | agent_id (FK, `ON DELETE CASCADE`), project_id, `kind` (`started`, `submitted`, `gate_verified`, `gate_needs_person`, `gate_failed`, `feedback_sent`, `pr_opened`, `merged`, `discarded`, `archived`, `card_approved`, `card_started`, `checks_flaky`, `budget_hit`, `not_branch`, `setup`, `checks_done`, `gate_batch`, `slot_wait`, `review_done`, `asked`, `sent_back`; a CHECK refuses others; migrations 8, 11, 13, 14, 16 and 18 rebuild the table to add kinds, keeping rows, ids, columns and indexes), `at`, an optional small `value` (gate rounds, the agent's tokens at merge, how many checks were flaky, the milliseconds of a wait, which gate step sent the work back: 0 checks, 1 reviewer, 2 conflicts), `board_id` / `card_id` for card events (migration 6), and `landing` on a `merged` event the landing queue made (migration 12: `FlowLanding` as JSON, milliseconds per state and hold reason and a check-run count; one this build cannot read is left out, the merge still counts), and `gate_batch` on a `gate_batch` event (migration 14: `FlowGateBatch` as JSON, `{ size, runs, outcome }`; an event whose batch this build cannot read is left out), and `dispatch` on the `card_approved` event of a card Autopilot started (migration 19: `FlowDispatch` as JSON, milliseconds per wait reason, [autopilot › Why a card waited](autopilot.md#why-a-card-waited); one this build cannot read is left out, the approval still counts). Ids, kinds, times and numbers only: never titles, goals or paths. Go with the agent ("Delete permanently", project removed); archived agents keep them. No retention window. Local only, never sent | `FlowRepo`: `add(event, { once? })` (writes nothing for an agent without a row; `once` = one per agent, kind and card), `setLanding(agentId, landing, since)` (on the agent's latest merge at or after `since`), `forAgent`, `trailsSince(ts)` (whole trails of agents with an event since), `trailsForBoard(boardId)`; feeds the Flow section of [screen-usage](screen-usage.md) |
| (in `agents.summary`) | `AgentSummary.reviewVerdict` (the builder's latest independent review) lives in the summary JSON, no column of its own | `AgentsRepo.saveSummary` |
| `schedules` | saved Spawns with a time rule (migration 7, [schedules](schedules.md)): `project_id` (cascade on project delete), `enabled`, `next_run_at` (index `schedules_next` where enabled), `data` = the whole `Schedule` JSON (spec, rule, anchor, last run); local only, never read from a repository; a row that no longer parses (Bypass, a bad rule) is skipped | `SchedulesRepo` (`store.schedules`): `list`, `get`, `count`, `put` (validated; new ids `sch-<uuid>`), `remove` |
| `settings` | the global `Settings` document (key `global`), including `keybindings` (action → combos; only changed actions) | `SettingsService` |
| `ui_state` | small JSON docs; `scope:<window>` holds the project scope; `schedules:confirmed` the person's yes to the first schedule switched on ([schedules](schedules.md#switching-on)); `boardapproval:<boardId>` a person's approvals of kanban cards (`{ [cardId]: { columnId, contentHash, approvedAt, approvedVersion?, approvedHash?, triage? } }`, [ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md), never in `board.json`); `orchestrator-told` what the orchestrator was last told of Autopilot and the line's settings (its agent's id, board ids and typed values, never a title or the settings themselves; [orchestrator](orchestrator.md#what-changed-since-its-last-message-mainservicesorchestrator-live-statets)); `line-changes` the Autopilot line's setting changes, oldest first, the newest 200 (`{ at, setting, from, to, projectId? }`, typed values only, never text; a small capped list, so a `ui_state` key rather than a table and no migration; [screen-autopilot › Before and after](screen-autopilot.md#before-and-after)); `autopilot:waits` why each approved card waits for Autopilot now (`{ at, boards: { [boardId]: { onAt?, cards: { [cardId]: { approvedAt, reason, since, ms } } } } }`, ids, reasons and times only; [autopilot › Why a card waited](autopilot.md#why-a-card-waited)); `cli:latest-models` the model the Claude Code CLI last ran for each family alias (`{ [family]: { id, cliVersion?, at } }`, `LatestModels`, written by `CliService` only when an id or CLI version changes, one map for all accounts; [screen-settings](screen-settings.md#latest-names-what-the-cli-ran)) | `UiStateRepo`: `scope(window='main')`, `setScope`; `LineChanges` (main's `services/line-changes.ts`: `record(before, after)`, `list(projectId?)`); `BoardApprovals` (`store.boardApprovals`: `records`, `stateOf`, `states`, `approve`, `consume`, `prune`, `afterUserApply`, `forget`; see [kanban-boards](kanban-boards.md#approval-by-a-person)) |
| `artifacts`, `artifact_uses` | artifacts index (meta JSON, folder) and the per-agent uses log | `ArtifactStore` ([artifacts.md](artifacts.md)) |
| `extensions` | `InstalledExtension` JSON | `ExtensionsRepo`: `list`, `get`, `byName`, `upsert`, `remove` |
| `custom_servers` | `CustomServer` JSON saved to "My settings" | `CustomServersRepo` (same API) |
| `secrets` | key, ciphertext BLOB | `SqliteSecretStore` |
| `push_devices` | browsers that get notifications from the web server (migration 21, [web mode › Notifications](web-mode.md#notifications)): name, the address at the browser's push service (unique), the device's public key and secret for encryption, turned on, last success, Vault alerts on or off (migration 23). The address and keys never leave main | `PushDevicesRepo` (`store.pushDevices`): `list`, `get`, `byEndpoint`, `put`, `succeeded`, `setVaultAlerts`, `remove`, `clear` |
| `vault_header`, `vault_entries`, `vault_grants`, `vault_log`, `vault_requests`, `vault_system` | the Vault (migration 20, `vault_requests` 22, `vault_system` 24; [vault](vault.md)): one readable header row (JSON: key parameters, salts, the wrapped vault key); every other row is a random id or a sequence number and one encrypted BLOB. Row 0 of `vault_log` keeps the number and hash of its newest row. `vault_grants` holds access given for always, `vault_requests` the requests nobody has answered yet, `vault_system` [what oIDE keeps there for itself](vault.md#system-entries), whose row id says what it is for (`model:<id>`) | `VaultStore` (`store.vault`) |

### Events

`append(event, raw?)`, `appendJson(event, rawJson?)` (the raw CLI line stored as the JSON text it
already is; the live path uses it for every event but `stderr`), `appendDraft(agentId, draft, raw?, ts?)` (assigns seq), `appendMany`,
`page(agentId, { beforeSeq | afterSeq, limit≤5000 })` → `{ events (ascending), hasMore }`, `list()`
(for `agents.events`), `raw(agentId, seq)`, `nextSeq`, `count`. `partial` deltas are never stored.
Reads of events never select the `raw` column (only `raw()` does).
`compactOlderThan(days=30, now)` turns each agent's older events into one `event_summaries` row and
deletes them; seq stays monotonic across compaction. Archived agents (Wall › Archived) and orchestrator
agents (`spec.kind`), archived or not, are compacted, not deleted: only bookkeeping events (`usage`, `context-usage`, `background-tasks`, `plan-usage`,
`stderr`, `unknown`) go into a summary row; the rest stay without their raw JSON, tool output cut to
4,000 characters, so Focus can still show the transcript read-only and the orchestrator's panel stays
[one continuous thread](orchestrator.md#one-continuous-thread). A row whose spec is not JSON has no kind and is
handled like any agent on the Wall. Until 2026-12-23 an orchestrator that was not archived lost its old events
like the others; those do not come back.

The hot statements (event and usage inserts, the summary UPDATE, `agents.get`, subagent upserts,
event pages) go through `cachedStatement(db, sql)` (`db.ts`): compiled once per database and reused,
since `node:sqlite` has no statement cache. Only for fixed SQL strings. The live path saves summaries
with `agents.writeSummary` (no read-back of the row); `saveSummary` returns the record for others.

Migration 3 adds `agents.archived_at`, `archive_reason` (CHECK: `merged`, `discarded`, `completed`,
`archived-by-user`) and `merge_commit`, mirrored from `summary.archived` by `saveSummary`.
`AgentsRepo.list({ archived })`, `listArchived({ projectId?, query?, limit, cursor? })` (newest
first, LIKE-escaped title search, total count; never an orchestrator) and `archivedWorktrees(projectId)`. `list()` reads rows
one by one: an unreadable row is skipped (`skipped`) and a stale summary repaired (`repaired`,
`repairAgentSummary` in protocol) instead of failing the whole list. See
[screen-wall](screen-wall.md#archived-agents).

## Settings (`settings.ts`)

`new SettingsService({ db })`: `get()`, `update(patch)` (deep merge: objects merge, arrays replace,
`null` resets a key to its default; validated with `Settings`, throws `ZodError`), `reset(section?)`,
`onChange(fn) → unsubscribe`, `loadErrors`.

- Defaults (`defaultSettings()`) = protocol defaults + built-in focus presets + built-in techniques,
  from the Settings design:
  - **Cheap**: Sonnet (medium) leads, subagents Haiku (low) (`subagent-model`).
  - **Balanced** (default): Opus (high) leads, routed by task size: simple Haiku (low), standard
    Sonnet (medium), complex Opus (high).
  - **Quality**: Opus (max) for everything (`single`).
  - Techniques (all "end of the agent's first message"): **Adversarial review** (on),
    **Full docs and tests** (off), **Quality gates must pass** (on).
- Built-ins are always present (re-added by id on load, `builtIn: true`); they can be edited and
  reset, not deleted: `savePreset`, `resetPreset`, `deletePreset`, `strategyFor(presetId?)`
  (`custom` = `models.lastUsedStrategy`), `techniques(projectPath?)`, `saveTechnique(t, projectPath?)`,
  `deleteTechnique`, `resetTechnique`.
- A stored document that stops validating is recovered section by section (`loadErrors`).
- Model versions: `models.versions` maps a family to `latest` or a pinned version; protocol
  `resolveModel(alias, versions)` gives what goes to `--model` (`KNOWN_MODEL_VERSIONS` is the
  shipped fallback table).
- `forProject(projectPath, { trusted })` → `EffectiveProjectSettings { settings, config,
  permissions, techniques, extensions, setup?, installDependencies, trusted, errors }`. Workspace trust: untrusted
  projects get no `setup` (and `installDependencies: false`), no `allow` rules (ask/deny still apply), no default-mode override, and
  their techniques start off. A project can never select Bypass unless Settings > Allow Bypass is on (on by default for Claude Code, ADR 0031).
  `saveProjectPermissions`, `saveProjectConfig`.

## `.oide/` files (`oide-files.ts`)

`config.json` holds `defaultMode`, `presetId`, `setup`, `installDependencies` (`false` turns off the
lockfile install a base-check worktree gets without a `setup`, [verification › Base comparison](verification.md#not-caused-by-this-branch-the-base-comparison))
and `humanPaths` (patterns that always need a
person, add-only, read leniently: entries that are not strings are dropped, not the whole file;
[human-paths](human-paths.md)). Settings holds the global list in `permissions.humanPaths`.

`readOideFile(repo, kind)` → `{ value, exists, errors }` for `config`, `permissions`, `techniques`,
`extensions`, `checks`; never throws (missing → defaults; bad JSON, unsupported `version` or schema errors →
defaults + messages). `readAllOideFiles(repo)`, `writeOideFile(repo, kind, value)` (validated,
pretty, atomic, keeps an existing `$schema` key and, in `config.json`, keys this version does not know), `parseOideFile`. Project techniques are forced to
`scope: 'project'`, `builtIn: false`.

`OideFilesWritten` (`oide-files-written.ts`, `store.oideWrites`, shared with `SettingsService.written`): every
write oIDE makes to a project's `config.json`, `permissions.json` or `techniques.json` goes through its `write`,
which records the sha-256 of the exact bytes in `ui_state` (`oide-files:written:<hash of the folder>`; a rewrite
replaces it). `ownNow(repo)` gives the files whose content is still exactly that, which local landing lets stay
uncommitted in the main checkout ([verification](verification.md), ADR 0038 amendment 2026-12-09). `checks.json`
and `extensions.json` are never recorded.

JSON Schemas for editors: `packages/protocol/schemas/oide-{config,permissions,techniques,extensions,checks}.schema.json`,
generated with zod v4 `z.toJSONSchema` (input side) by `pnpm --filter @oide/store gen:schemas`. A
test fails when they are stale. The script runs the TS sources with Node's type stripping and a
small `.js`→`.ts` resolve hook (`scripts/register-ts.mjs`). Type stripping cannot run TypeScript-only
runtime syntax (constructor parameter properties, `enum`, `namespace`), so `@oide/protocol`'s tsconfig
sets `erasableSyntaxOnly` and `pnpm typecheck` rejects it there before it breaks the generator.

### `.oide/checks.json` and what is kept next to it

`checks.json` (`ProjectChecks`: version 1, at most 20 `{ id, name, command, timeoutSec }`) is its own
file because an older build strips unknown fields when it rewrites `config.json`. See
[verification](verification.md), [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md).

- Accepted list: the sha256 of the accepted checks (canonical JSON of `id`, `name`, `command`,
  `timeoutSec`, in order) is kept per project in `ui_state` under the key `checks:accepted:<projectId>`.
  It lives in the local database only, never in the repo, so a pull never accepts a list for you.
- Check output: `<userData>/check-output/<agentId>/<checkId>.log` (last 64 KB, ANSI stripped), read by
  `checks.output`, deleted when the agent is removed. Not in the database, logs or telemetry.
- The last run's result (statuses, exit codes, durations, fingerprint) is `AgentSummary.checksRun`
  in the agent's summary JSON.

## Secrets (`secrets.ts`)

`SecretStore { get, set, delete, has, keys(prefix) }`. `new SqliteSecretStore(database, cipher)`
keeps ciphertext in `secrets`; `cipher` is `{ encrypt, decrypt, available? }`, which the desktop
app fills from Electron `safeStorage` (writes refused when encryption is unavailable).
`MemorySecretStore` for tests. Keys are namespaced and validated: `model:<id>`, `ext:<name>:<key>`,
`mcp:<server>/oauth/…`, `mcp:<server>/header`, `mcp:<server>/origin`, `mcp:<server>/env/<VAR>`, `voice:<provider>`, `push:vapid` (the web server's key for [notifications](web-mode.md#notifications)) (`secretKeys.*` helpers, `deletePrefix`; `model:` has none, since only `security/model-keys.ts` may use it; `mcp:` belongs to `security/mcp-tokens.ts` in the same way). Claude
credentials are never stored; the namespaces leave no slot for them.

The [Vault](vault.md) is separate: `SecretStore`'s key is in the OS keychain or, on a server, in a file that agents
can read; the Vault's is never on disk unwrapped. The person can [move the keys of custom models and the tokens of MCP servers](vault.md#system-entries) into the Vault, each by itself. `model:` or `mcp:` is then empty here for good:
what turns up in it again is not used.

## Credential guard

`test/no-credentials.test.ts` scans source under `apps/`, `packages/`, `extensions/`, `tools/`
(skipping `node_modules`, build output, `docs/`) for the CLI credentials file name, the Claude Code
keychain item, the OAuth block key, and keychain lookups for Claude, and fails the build on a hit.

## Gaps

- No repository for "sessions" separate from agents: the CLI session id lives on the agent row.
- Usage retention (`deleteOlderThan`, 90 days) and event compaction (30 days) are not scheduled here;
  main runs them once at startup ([desktop-shell](desktop-shell.md), Lifecycle).
- `node:sqlite` prints an ExperimentalWarning; main suppresses it (ADR 0001).
