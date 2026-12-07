# Telemetry (opt-in usage analytics and error reports)

oIDE can send anonymous usage analytics and crash and error reports to Umami, **only when the user
opts in**. Decision and reasons: [ADR 0011](../../adr/0011-telemetry.md). Related: [security](security.md),
[reliability](reliability.md) (local crash reports, the log redactor), [screen-settings](screen-settings.md)
(Settings › Privacy), [protocol](protocol.md), [desktop-shell](desktop-shell.md).

## Rules (enforced in code)

- **Nothing before consent, except bare screen views.** `settings.privacy.usageAnalytics` and
  `settings.privacy.errorReports` default to off. Main queues no event, session data, web vitals or
  error, and creates no install id, until a switch is on. Errors raised before settings load wait in
  memory (at most 20) and are dropped unless the stored settings say yes.
- **Anonymous screen views** (ADR 0011, amended 2026-12-01, asked for by the product owner to count
  open copies in Umami's realtime view): while usage analytics is off (not answered yet, "No thanks",
  or switched off), every screen view is still sent as a bare pageview (`url`, `title`, `referrer`
  of the synthetic screen paths below) with a **run id**: a random UUID made on the first view of the
  run, kept in memory only, never the install id and never sent with an error report. No events,
  `identify`, web vitals or `x-umami-cache` token go with it (`UmamiClient` keeps those batches apart:
  `enqueueUsage(body, true)`, `setAllowed({ pageviews })`). Same fingerprint as usage (`ip:
  127.0.0.1`, version-free UA), so each run is one Umami session with no location. Unavailable
  telemetry (env, tests, compiled out) sends none.
- **First-run question** (`components/TelemetryConsent.tsx`): shown 1.2 s after the window is ready,
  when main's `telemetry.status` says `showPrompt`. "Share usage and crash reports" turns both on,
  "No thanks" turns both off, and both answers are final (`consentAnswered`). Esc or the scrim means
  "not now": it is asked again on the next launch, **at most twice in all** (`MAX_CONSENT_PROMPTS`),
  then never. Changing a switch in Settings also counts as an answer. Its body (with "What's
  included" open) scrolls inside the dialog, so both answers stay on screen in a short window.
- **One switch stops everything of its kind at once.** Off drops that queue (usage off: the
  identified items; screen views then go on anonymously). When both are off, the
  request in flight is aborted, the install id is deleted from `<userData>/telemetry.json`, and the
  next opt-in makes a new one.
- **Never on** with `DO_NOT_TRACK=1`, `OIDE_TELEMETRY=0`, under Vitest or `NODE_ENV=test`, in every
  e2e launch (`apps/desktop/e2e/app.ts` sets `OIDE_TELEMETRY=0`), or in builds with telemetry compiled
  out. Then there is no question, the switches are disabled, and no network session is created.
- **Main is the only sender.** No remote script in any window, CSP unchanged. The renderer reports
  over `telemetry.track` (Zod-validated, at most 120 per minute) and main decides.
- **Dev runs are separate.** Unpackaged runs send hostname `oide-dev` and environment
  `development`; release builds send `oide` / `production`.
- Credentials: telemetry code never touches Claude credentials (hard rule 3).

### Never sent

File paths, project, repository or branch names, agent titles or goals, prompts, model output, tool
inputs, commit messages, artifact contents, extension settings, env values, URLs the user visits,
Claude account information, ids of custom or local extensions, setting values. Session recording
(`recorder.js`) is not used.
The Usage screen's flow numbers (`flow_events`: lead time, waiting time, first-pass yield, fix rounds,
flaky checks per week, tokens per merged change, the board header line) stay on this computer: no event carries them, and
the `/usage` page view is the only thing sent about that screen ([screen-usage](screen-usage.md#flow)).

### Allowed

App version, channel, OS family and version, arch, Electron version, locale, OS region setting (country), screen size rounded to
100 px, Claude Code CLI version (major.minor in events), counts, durations and buckets, enum-like values
(screen, model family such as `opus`, effort, permission mode, outcome, tool category such as `Bash` /
`Edit` / `mcp`), feature-used events, ids of extensions from the official marketplace index.

## How it is sent (Umami v3.5.0)

`data.frostlogic.se` runs Umami **v3.5.0** (from its `/api/scripts/telemetry`; its `script.js` has
the `error`, `performance` and `identify` collectors). Payloads match the official tracker and the
server's request schemas (`src/app/api/send/request-schema.ts`, `src/lib/errors/schema.ts`); the unit
test `apps/desktop/src/main/telemetry/umami.test.ts` holds a copy of those schemas.

| Kind | Endpoint | Body |
| --- | --- | --- |
| Screen view | `POST /api/batch` | `{ type: 'event', payload: { website, hostname, language, screen, title, url, referrer?, id, ip, userAgent } }` |
| Event | `POST /api/batch` | the same plus `name` and `data` |
| Session data | `POST /api/batch` | `{ type: 'identify', payload: { …, id, data } }`, once per run |
| Web vitals | `POST /api/batch` | `{ type: 'performance', payload: { …, url, fcp?, lcp?, cls?, inp?, ttfb? } }` |
| Error | `POST /api/send` | `{ type: 'error', payload: { version: 1, website, eventId, timestamp, name, message, stack, handled, url, id, screen, language, release, environment, tags } }` |

- `id` is the anonymous install id (Umami's distinct id). Headers as the tracker's: `content-type`,
  `x-umami-website-id`, `x-umami-hostname`, and the `x-umami-cache` token the server returned (memory
  only).
- **One session per install.** Umami v3.5.0 makes the session id from website, IP, User-Agent, a salt
  (monthly unless the server sets `SALT_ROTATION`) and the distinct id (`src/lib/collection-session.ts`).
  The request IP changes with the network (Windows rotates its temporary IPv6 address daily) and
  Electron's default User-Agent carries the app and Chromium versions, so one person used to show up
  as a new session after most launches and after every upgrade, and the **Retention** report (which
  counts session ids) showed almost no one coming back. Usage payloads now carry `ip: '127.0.0.1'` and
  a constant, version-free, browser-like `userAgent` (`stableUserAgent(platform)` in `umami.ts`; only
  the OS family is in it), so the session is the install id and stays the same across restarts,
  networks and oIDE, Electron and OS upgrades. The telemetry network session sends the same
  User-Agent header (error reports cannot set it in the payload; they still carry the real request IP,
  so they may sit in a separate session). Side effect: Umami stores no location for usage (the
  loopback IP has none); the OS region setting goes in session data as `country` instead. A browser-
  like UA is required: Umami drops requests whose UA looks like a bot, such as Node's `node`.
- Retention caveat: the session id still changes when Umami's salt rotates (by default at the start
  of each month). For retention across months, set `SALT_ROTATION` on the server to a fixed string
  (any value that is not a period name), which makes the salt constant.
- No `timestamp` on usage payloads (Umami would treat them as historical imports).
- Main's session `oide-telemetry` (in memory, no cache, no permissions) only lets requests to the
  compiled-in Umami origin through; the window's session still has no network route.
- Queues: 200 usage items, 20 errors (new items dropped when full); usage flushed every 30 s or at 20
  items, errors after 2 s; errors at most 10 per minute and 100 per run, the same error at most once in
  10 minutes; web vitals at most once per screen per 30 minutes. Backoff 5 s doubling to 5 min with
  jitter, 3 attempts; 429 drops the queues and waits `Retry-After` (1 to 300 s); 4xx drops the batch; a
  `disabled` or bot answer stops for the run; offline (`net.isOnline()`) makes no request. Nothing is
  persisted: unsent items are dropped on quit after one last flush of at most 2 s. Persisting them would
  write usage data to disk and could send it after the user changed their mind.

## Screen views

Synthetic URLs only: `/wall`, `/focus`, `/spawn`, `/source-control`, `/review`, `/files`, `/artifacts`,
`/marketplace`, `/usage`, `/extension`, and `/settings/<section>` (`cli`, `models`, `antigravity`, `codex`, `agents`, `tech`, `perms`,
`projects`, `artifacts`, `ext`, `keys`, `look`, `editor`, `privacy`, `updates`, `diag`). No agent ids, paths or
extension names. Events carry the current screen as their `url`.

## Event catalogue

The source of truth is `TELEMETRY_EVENTS` in `packages/protocol/src/telemetry.ts`; Settings › Privacy
› See what's sent lists it in the app. Values in brackets are the only ones allowed.

| Event | From | Properties | Product question |
| --- | --- | --- | --- |
| `app_started` | main | `app_version` (e.g. `0.5.1`, or `unknown`), `cold_start_ms`, `cli_found`, `cli_version` (major.minor / unknown / none), `cli_path_set` (a CLI path is set in Settings), `shell_path` (`added` / `unchanged` / `timeout` / `failed` / `skipped`: how the login shell answered when asked for its PATH at this start; never the PATH), `shell_path_saved` (startup used the PATH saved at an earlier start because the shell had not answered in time or failed), `agy_found` / `agy_version` (the Antigravity CLI was found, and its major.minor / none; ADR 0030), `codex_found` / `codex_version` (the Codex CLI was found, and its major.minor / none; ADR 0040), `projects`, `agents` (count buckets) | Which oIDE versions are people running, how fast does oIDE start, on which CLI versions, how big are workspaces? Does oIDE find the CLI and the shell's tools by itself, or do people have to set the CLI path? How many people have Antigravity's or Codex's CLI too? |
| `update_installed` | main | `from_version`, `to_version` | Do people move to new versions? |
| `update_install_started` | main | `trigger` [header (the header Update button), settings (Restart to update in Settings), quit (Install when oIDE closes)], `channel` [stable, beta]; once per install | How do people apply updates: header button, Settings, or by quitting? |
| `whats_new_closed` | main | `via` [button (Got it), dismissed (×, Esc, the scrim), changelog (Full changelog)], `releases` (count bucket of versions shown); once per update, when the What's new dialog closes ([whats-new](whats-new.md)) | After an update, do people read What's new, close it at once, or open the full changelog? Never the version notes. |
| `window_opened` | main | `trigger` [shortcut (Ctrl/Cmd+Shift+N), command (command bar), menu (macOS File menu), dock (macOS Dock menu), taskbar (Windows jump list), relaunch (oIDE started again while running)], `windows` (count bucket of open windows, the new one included) | Do people work in more than one window, how do they open them, how many do they keep open? |
| `app_menu_used` | main | `item` [the macOS menu bar item ids in `APP_MENU_ITEMS`, e.g. settings, newAgent, goFiles, findInFiles, documentation]; native roles (Copy, Minimize, …) are not sent | Which macOS menu bar items do people use, and which are never opened? |
| `update_checked` | main | `outcome` [available, not_available, no_release (nothing published on GitHub yet), feed_missing (the newest release has no `latest*.yml` for this platform, e.g. still publishing), error], `channel` [stable, beta]; once per finished update check, background or manual | Does auto-update work in the field, and why do checks fail? |
| `telemetry_opt_in` | main | `source` [prompt, settings], `errors` | Where do people opt in? Sent only on opt-in, never on opt-out. |
| `agent_spawned` | main | `model` [opus, sonnet, haiku, fable, gemini, gpt, custom, other; agy slugs count as their family, Codex's `gpt-…` slugs as `gpt`, never the slug], `provider` [claude, antigravity, codex], `effort` [low…max, default], `strategy`, `mode`, `work_in`, `attempts`, `has_attachments`, `has_context`, `techniques`, `extensions` (counts), `auto_title` (the title is a stand-in the agent is asked to replace), `other_account` (runs on an extra Claude Code account, never which one) | Which models, efforts, modes and isolation do people pick? |
| `agent_finished` | main | `outcome` [ready-for-review, done, error, stopped], `duration` (bucket), `duration_ms`, `first_output_ms` (spawn to first output), `subagents`, `tokens`, `turns` (buckets), `error_code` [auth, model_not_found, api_error, spawn, protocol, other] | How do runs end, how long, how fast is the first output? |
| `permission_answered` | main | `decision` [allow, always, deny], `tool` [Bash, Edit, Write, Read, Search, Web, Task, Plan, Notebook, Question, mcp, other], `wait` (bucket), `implement_in` [acceptEdits, default] (only when a plan is approved) | Which tools ask, how do people answer, how long do agents wait? When a plan is approved, do people let the agent edit automatically or ask before each edit? `Question` is an agent's AskUserQuestion: `allow` means the user sent answers, `deny` that they skipped it. Antigravity's tools count in the same categories (`run_command` Bash, `edit_file` Edit, `write_file` Write, `read_file` Read, `update_steps` Plan, `invoke_subagent` Task, `mcp_*` mcp). Codex's calls carry Claude Code's names already (`Bash`, `Edit`, `Write`, `WebSearch`, `mcp__<server>__<tool>`; ADR 0040). |
| `agent_merged` | main | `result` [merged, conflicts], `local_changes` [none, stashed_restored, stashed_kept], `duration_ms` (how long Merge kept the person waiting, timed by the IPC router; ≤ 24 h) | How often is agent work merged, and does it conflict? How often were uncommitted main-checkout files in the way (stashed, then put back or kept in the stash)? How long does Merge take? |
| `merge_conflict_predicted` | main | `files` (bucket), `binary`, `submodules` (booleans); once per agent and pair of commits, from `git.predictMerge` | How often does "Merge into main?" predict conflicts, how many files, binary or submodules involved? |
| `merge_conflict_sent_to_agent` | main | `source` [prediction, merge], `files` (bucket), `agent` [running, resumed, unarchived], from `git.askToResolve` | Do people hand conflicts back to the agent, and does it have to be resumed or unarchived first? |
| `agent_started_by_agent` | main | `by` [board, artifact, agent], `outcome` [started, denied, abandoned, off, nested, limit, refused], `mode` (started only), `card` (the agent asked to link a board card) | Do agents start other agents ([ADR 0027](../../adr/0027-agents-start-agents.md)), from a board agent, another artifact agent or a worktree agent, in which mode, for a card, and how often does the user decline (`denied`, in oIDE's prompt), the prompt go away unanswered (`abandoned`: the call dropped, the agent removed, oIDE quit) or main refuse (setting off, an agent started by an agent, the live limit, anything else)? From `AgentStarterService` (`services/agent-starter.ts`). Never the goal, title, model, board or card. |
| `issues_synced` | main | `outcome` [ok, error, unavailable], `added` (count bucket) | Do boards bring GitHub issues in as cards ([kanban-boards](kanban-boards.md#sources-github-issues)): how often a sync runs, how often it fails (a gh error) or cannot run (gh missing or signed out, offline, untrusted project, no git remote), and how many cards one adds? From `IssueSyncService` (`services/issue-sync.ts`): every sync that ran gh, and Sync now clicks that could not run (the timer's skips send nothing). Never titles, bodies, labels, issue numbers, repository names, URLs or gh's messages. |
| `autopilot_toggled` | main | `enabled` (boolean), when the person switches Autopilot on (after the first-time dialog) or off for a board (`AutopilotService`, `services/autopilot.ts`) | Do people switch Autopilot ([ADR 0039](../../adr/0039-autopilot-dispatch.md), [autopilot](autopilot.md)) on for their boards, and do they switch it off again? Never the board, its title or its cards. |
| `autopilot_main_hold` | main | `kind` [started, ended, check_again], `outcome` [passing, tip_moved, list_changed (ended); passing, failing, unknown, none (check_again)]; once when a hold on main starts (`BaseChecksService` `onHold`), once when it ends, once per **Check main again** (`AutopilotService.checkMain`) | Autopilot holding while main fails a check: how does a hold end (the checks pass on the same tip, main moved, the list changed), and do people use Check main again, with what answer? Never the project, the check or the commit. |
| `main_fix` | main | `outcome` [started (Autopilot started a fixer agent for main's failing check or red CI), landed (its fix was merged into main), failed (its gate failed after its rounds, its budget ran out, it errored, was discarded, or main (or its CI) still failed after its fix landed: no second fixer for the same failure), waiting_person (Verified, and the project lands through a person)], `source` [checks (a declared check fails on main), ci (main's CI on GitHub is red), both (the two on the same commit, one fixer)], once per step per fixer, from `MainFixService` (`services/main-fix.ts`) | Main fails: does oIDE fix main on its own ([autopilot](autopilot.md#fix-main-on-its-own)), how often does the fix land without a person, how often does it fail or wait for one, and does fixing red CI work as well as fixing a failing check? Never the project, the check, the workflow, the commit, the card or the agent. |
| `autopilot_budget_hit` | main | `kind` [tokens, time], once each time an unattended card goes over its budget per card and oIDE pauses it (`CardBudgetService`, `services/card-budget.ts`) | How often does an unattended card (Autopilot, a schedule, or by hand with the option on) go over its [budget per card](autopilot.md#budget-per-card), and is it the token cap or the working time? Never the card, its tokens or its time. |
| `main_ci_watch` | main | `outcome` [red (a workflow's latest finished run on a project's default branch failed: oIDE adds a card), green (it passes again after red)], once per change per workflow; a first look at a green workflow sends nothing | Main stays green ([autopilot](autopilot.md#main-stays-green)): how often does main turn red under parallel agents and auto-merge, and how often green again? From `MainCiWatcher` (`services/main-ci.ts`). Never workflow, branch or repository names, run ids, URLs, job names, commit subjects or gh's messages. |
| `autopilot_readiness_opened` | renderer | `from` [header, switch, board_settings, menu], `ready` (0..10 stations ready); once per opening of a board's readiness panel (not when it is already open) | Do people open Autopilot readiness ([autopilot](autopilot.md#setup-readiness)), from where (the header's "Ready: n of 10", the switch when a station is missing, Columns and properties, the board menu), and how ready is the board when they do? Never the board, its project, its cards or which stations are missing. |
| `autopilot_readiness_action` | renderer | `station` [project, board, cards, checks, gate, human-paths, landing, merge, main-ci, limits], when a station's action is clicked in the panel | Which station of the line do people fix from the readiness panel? Never the card, the project, the check commands or the settings' values. |
| `schedule_saved` | main | `rule` [daily, weekdays, hours], when a schedule is saved (created or edited) (`ScheduleService`, `services/schedules.ts`) | Do people save schedules ([schedules](schedules.md)), and which kind of time rule do they use? Never the goal, the project, the times or the days. |
| `schedule_run` | main | `outcome` [started, skipped_missed, skipped_live, skipped_limits, failed], `manual` (boolean: Run now); once per due time (one `skipped_missed` for all the times missed while oIDE was closed) and once per Run now that reaches a start | When a schedule comes due, does its agent start, or is it skipped because oIDE was closed or asleep, the previous run was still on the Wall, the governor held it for 30 minutes, or the start was refused? Never goals, projects or times. |
| `autopilot_start` | main | `outcome` [started, held], `reason` (held only) [no_slot (no free slot, an agent queued on the account, or the one-a-minute pace), rate_limited, usage_ceiling, daily_cap, review_wip, paused, nothing_eligible, untrusted, signed_out, main_failing (the gate found one of the project's declared checks failing on main)]; `started` once per agent Autopilot starts, `held` once per change of reason per board (not per evaluation) | Does Autopilot start agents for approved cards, and when it holds back, which line of the governor holds it? Never titles, ids, goals or the board. |
| `verification_gate` | main | `outcome` [verified (every step that ran passed), failed (the bound was reached, or a step could not answer: no verdict, rate-limited, the fix turn ended without a submit, oIDE quit), needs_person (every step passed, but the work touches paths that always need a person, ADR 0035), checks_missing (the project declares checks but none ran: a changed list not accepted on this machine, an unreadable list, checks off, or they could not start; never Verified), base_failing (every failed check failed on the branch's base, main, too: nothing was sent and no round used; [verification › Not caused by this branch](verification.md#not-caused-by-this-branch-the-base-comparison)), cancelled (the user took over: a message, Stop, Pause, Send feedback, Ask to resolve; or the agent was stopped or asked a question)], `rounds` (count bucket of the send-backs in a row), `checks` [none (skipped or not run), passed, failed], `reviewer` [off (also skipped), pass, fail, no_verdict], `trigger` [submit (the agent submitted), changed (oIDE re-verified Verified work that changed), restart (checks run again after oIDE quit while they ran), main_moved (gate failed work whose failure was not its branch's, checked again after main moved)], `review_kept` (boolean: only main was merged in cleanly, or work once Verified without its checks had them run, and the reviewer's earlier pass was kept), `merge_only` (boolean: Verified, and the only change since the work was last Verified is main merged in, conflicts resolved or not; its card got one line and no ready notice went out), `missing` [not_accepted (the checks list changed and is not accepted on this machine), unreadable (`.oide/checks.json` could not be read or parsed, git failing included), off (checks off in Settings), not_run (they could not start)] (only with `checks_missing`), `base_failing` (boolean: a check that failed on the branch failed on its base, main, too); once per gate that ends, from `VerificationService` (`services/verification.ts`); a gate that clears with no evidence sends nothing. What produced a verdict (`AgentVerification.producedBy`) adds nothing to it: the oIDE version is already session data, and the checks-list hash and reviewer CLI version stay local (Usage › Flow) | Does the verification gate ([ADR 0036](../../adr/0036-verification-gate.md), [verification](verification.md#the-verification-gate)) get agents to Verified on their own: how often does it end verified, failed or cancelled, after how many send-backs, what did the checks and the reviewer say, how often did declared checks not run at all (checks_missing), and how often does it re-verify changed work on its own (and keep the review after a clean merge of main), and how often does gate failed work come back to Verified once main moves? Never the agent title, goal, check names, commands, output, findings or paths. |
| `review_agent_run` | main | `trigger` [manual (Review › Request a review), gate (started by the verification gate, ADR 0036)], `outcome` [pass, fail, no_verdict (the reviewer ended its turn without a verdict, even after a nudge), cancelled (a message to the builder, Stop, or an agent removed), error (the review could not start, or the reviewer errored)], `findings` (count bucket of the findings in the verdict; 0 without one), `criteria` (count bucket of the acceptance criteria the review had; 0 without), `unmet` (count bucket of the criteria the reviewer found unmet; 0 without a verdict), `reviewer` [same (the builder's own CLI reviewed), cross (another vendor's CLI reviewed)], `provider` [claude, antigravity, codex: the CLI the reviewer ran on; unset when the review could not start before a CLI was chosen], `fallback` (boolean: Settings › Reviewer asked for another CLI, which was not found, signed out, out of quota, or failed, or Another CLI skipped one in its order; a cross-vendor reviewer that hands over counts once as `error` / `cross`, then its fallback as `same` with `fallback`), `evidence` (count bucket of the screenshots of the running app the reviewer was shown on its first message, [ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md); 0 without), `scope` [full, resolution (only how a merge of main with conflicts was resolved, [ADR 0036](../../adr/0036-verification-gate.md))] | Do independent reviewer agents ([ADR 0034](../../adr/0034-reviewer-agents.md), [verification](verification.md)) end with a verdict: how often do reviews pass, fail, end without a verdict, get cancelled or fail to run, what starts them, how many findings do they report, how many acceptance criteria ([kanban-boards](kanban-boards.md#acceptance-criteria)) do they judge and find unmet, how often does the other vendor's CLI review ([cross-vendor review](verification.md#cross-vendor-review)), how often does it fall back to the builder's own CLI, and how often does a merge of main with resolved conflicts get a resolution review instead of a full one? From `ReviewerService` (`services/reviewer.ts`). Never the agent or reviewer title, goal, summary, finding text, criterion text or note, path or model. |
| `page_captured` | main | `outcome` [ok, refused (not a loopback URL, a redirect or navigation to another origin, or the per-turn limit of 20), timeout (the page did not load and settle within 15 seconds), error (nothing answered, the page crashed or rendered nothing, the image could not be stored)] | Do agents capture screenshots of the pages they build (`capture_page`, [ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md), [verification](verification.md)), and how often is a capture refused, timed out or failed? One per call that reaches oIDE (`PageCaptureService`, `services/page-capture.ts`, and `OideMcpServer` for a URL refused before main). Never the URL, the port, the caption, the image or anything the page showed. |
| `agent_titled` | main | `after` (duration bucket since the run started), at a lead `title-changed` (the agent called `set_title`); never the title | Do agents asked to name their task do so, and how soon? |
| `merge_conflict_resolved` | main | `duration` (bucket), at the agent's next lead `review-submitted` after the conflicts were sent | How long does an agent take to resolve merge conflicts? |
| `needs_person_flagged` | main | `files` (count bucket), `built_in`, `global`, `project`, `scripts`, `dependencies`, `unreadable` (booleans: which kinds of rule matched, from the sample; `scripts`: the package.json rule caught a script a check reaches, a lifecycle script, or any script when the reach is unknown; `dependencies`: a dependency or package-manager field), when a submit_for_review's diff touches [paths that always need a person](human-paths.md) (`HumanPathsService`) | How often does submitted work need a person whatever the checks say, and which kind of rule catches it (is the package.json rule mostly scripts or dependencies)? Never a path, a pattern or a script name. When the verification gate's `verification_gate` event lands it gains the outcome `needs_person`. |
| `agent_discarded` | main | `worktree_deleted` | How often is agent work thrown away? |
| `agent_archived` | main | `reason` [merged, discarded, completed, archived-by-user] | Why do agents leave the Wall? |
| `agent_unarchived` | main | `artifact` (boolean) | Do people bring archived agents back, and do they continue an artifact's earlier conversation from its Agent panel's History (`artifact`: the agent was an artifact agent)? |
| `agent_deleted` | main | none | Do people delete archived agents for good? |
| `pr_opened` | main | `existing`, `draft` (`agent` / `template` / `plain` / `given`, new PRs only) | Do people open PRs instead of merging locally? Do new PRs follow the project's conventions (agent draft, project template) or go up as the plain summary? |
| `pr_pushed` | main | `commits` (count bucket), `committed` | Do people send follow-up work to an open PR (Push to PR), how many commits at a time, and how often did oIDE commit leftover files first? Never the URL. |
| `changes_reverted` | main | `files` (count bucket), `all` (no file pick), from `git.discard` | Do people throw away uncommitted main-checkout changes from Source control (Revert…), how many files, all or a pick? Never the paths. |
| `branch_switched` | main | `source` (`local` / `remote` / `new`), `carried` (uncommitted changes came along), from `git.switchBranch` | Do people change the main checkout's branch from Source control, to which kind of branch, and with changes in the folder? Never the branch name. |
| `leftovers_cleaned` | main | `action` (`row`, `merged`, `orphan-folders`), `branches`, `folders`, `failed` (count buckets), `unmerged` (an unmerged branch was confirmed), from `git.leftoverRemove` | Do people clean up leftover agent branches and worktree folders (Settings › Projects), with which action, how many at once, and do they confirm deleting unmerged commits? Never branch names or paths. |
| `file_changes_discarded` | main | `files` (count bucket), `checkout` [main, worktree], from `files.discardChanges` | Do people throw away changes from the Files tree (right click › Discard changes), in the main checkout or an agent worktree, and how many files at once? Never the paths. |
| `project_pulled` | main | `from` [sidebar, source_control], from `git.pull` | Do people bring a project up to date from the Projects sidebar's Pull button (shown after a background fetch finds new commits) or from Source control? Never the project, branch or commits. |
| `diverged_pulled` | main | `strategy` [rebase, merge], `outcome` [ok, conflict], `pushed`, `from` [sidebar, source_control], from `git.pullDiverged` | When main and its upstream have diverged, do people rebase or merge from oIDE, does it go through or conflict, and do they push straight after? Never the project, branch, commits or file names. |
| `diverged_sent_to_agent` | main | `files` (count bucket), from `git.resolveDiverged` | When combining a diverged main conflicts, do people hand it to an agent, and how many files? Never the paths. |
| `pr_view_opened` | main | none (the URL is never sent) | Do people follow an agent's PR from oIDE? |
| `pr_merged_detected` | main | none | How often does oIDE see an agent's PR merged? |
| `branch_kept_current` | main | `outcome` [merged (main came into a waiting branch cleanly), conflicts (a new conflict with main: nothing merged)], `pr` (the branch has an open PR, so `origin/<base>` was merged), `gated` (conflicts only: the verification gate sent them as a round; else Ask to resolve is offered), from `GitService.keepBranchCurrent` when Settings › Agents › Keep waiting branches current with main is on ([ADR 0038](../../adr/0038-landing-policy.md#amendment-2026-12-02-keep-waiting-branches-current-with-main)) | How often does keeping branches current merge main cleanly, and how often does it find conflicts? Never branch names, files or commits. |
| `merge_conflict_auto` | main | `outcome` [resolved (every conflicted hunk only added lines on both sides: oIDE kept both and committed the merge, no agent turn), needs_agent (another kind of conflict: Ask to resolve as before)], `hunks` (CountBucket of conflicted hunks found), from `GitService` when keeping a branch current or local landing merges main in and it conflicts, with Settings › Projects › Resolve conflicts where both sides only added lines on ([ADR 0038](../../adr/0038-landing-policy.md#amendment-2026-12-02-conflicts-where-both-sides-only-added-lines)). An auto-resolved merge sends no `branch_kept_current`. | How often are conflicts with main only two sets of added lines, resolved with no agent turn? Never file names, paths or contents (the conflict hotspots list stays on this computer). |
| `pr_auto_opened` | main | `outcome` [opened (a new PR), pushed (verified work went up to the open PR), failed (gh or git refused; toasted once)], from `GitService.autoOpenPr` when the project's How work lands is Pull request and an agent reaches Verified ([ADR 0038](../../adr/0038-landing-policy.md)) | How often does landing open a pull request (or push to the open one) for Verified work, and how often does gh refuse? Never PR numbers, URLs, branches, titles or gh's message. |
| `local_landing` | main | `outcome` [merged (merged into main, push off), pushed (merged and pushed), push_failed (merged, the push failed), checks_failed (the checks failed with main merged in: sent back as a gate round), conflicts (main conflicts with the branch, or the branch with main), failed (the gate did not run again, or git refused the merge), reverted (a person clicked Revert this merge)], `gated` (conflicts only: the verification gate sent them to the agent as a round, under Autopilot or with Keep branches current on; false when Ask to resolve is left to a person), from `LocalLandingService` when the project's How work lands is Merge into main (push_failed: the remote refused the push, which stops the project's queue) ([ADR 0038](../../adr/0038-landing-policy.md#local-landing-a-merge-queue-for-verified-work)) | How often does the local merge queue land verified work, how often do the checks fail once main is merged in, and how often does a person undo a merge? Never repository, branch or agent names, commit ids, file names or git's message. |
| `landing_mode_changed` | main | `mode` [manual, pull_request, merge_main], once per project whose Settings › Projects › How work lands changed (a saved change only; the one-time migration of the old switches sends nothing) ([ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-02-one-choice-per-project)) | Which landing mode do people choose per project, and how often do they change it? Never the project, repository or branch name. |
| `pr_auto_merge` | main | `outcome` [requested (oIDE asked GitHub to auto-merge a verified PR it opened), refused_unprotected (the base branch requires no check or review, or its rules could not be read: not asked; once per project and base an hour), held_main_red (the base branch's CI is red and the project's Hold while main is red is on: not asked; once per PR head, [autopilot](autopilot.md#main-stays-green)), turned_off_stale (a new head that is not the verified work: oIDE turned its request off), error (gh refused; toasted once), merged (a PR oIDE had asked to auto-merge was merged)], from `GitService.autoMergePr` when Settings › Projects › Ask the forge to merge verified pull requests is on ([ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge)) | How often does landing end in a merge by the forge, how often does the guard stop it, and how often does gh refuse? Never repository, branch or base names, PR numbers, URLs, the merge method or gh's message. |
| `pr_autofix` | main | `kind` [conflicts, ci], `outcome` [sent, pushed, push_failed, gave_up, not_run (kind `ci`: every failed check was a job that never ran or was cancelled by another job's failure, so no agent turn, [CI that did not run](autopilot.md#ci-that-did-not-run-no-runner-knock-on-cancels)), held (kind `conflicts`, Autopilot agents: the PR conflicts but the conflicts could not be sent; once per PR head and reason, [held conflict fixes](git-worktrees.md#pr-auto-fix))], `attempt` (count bucket; `0` on `not_run`), `verified` (boolean, on `pushed`: false for a conflict fix pushed before its reviewer, or with no gate), `reason` (on `held`: [budget (over its budget per card), gate (the verification gate works on it), resume_blocked (it cannot be resumed), status (an error, a question, a pause)]) | When an agent's PR conflicts or fails CI, how often does oIDE hand it back on its own, is the fix pushed, how often does it give up after 3 tries, how often did CI fail only because GitHub had no runner (or cancelled a job after another failed), and how often, and why, could an Autopilot agent's PR conflicts not be sent? Never check names, files, branches or PR numbers. |
| `pr_checks_finished` | main | `result` [success, failure] | Do agents' PRs pass CI? Sent once per CI run, when the checks oIDE watched running finish. Never the check names. |
| `checks_run` | main | `trigger` [submit (the agent submitted for review), manual (Run checks / Run again in Review)], `outcome` [passed, failed, timed_out, cancelled, environment (it failed, but like an overloaded machine rather than the code: a timeout, more than twice the check's usual time, or only load errors, and no assertion failure; [overloaded machine](verification.md#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm))], `waited_ms` (optional; how long the run waited in the queue for a slot and for the machine, 0 to 86 400 000), `checks` (count bucket of checks in the run), `flaky` (count bucket of checks that failed, then passed when the gate ran them once more; `0` for manual runs; [flaky checks](verification.md#flaky-checks-one-rerun-before-a-send-back)); `file_reruns` (count bucket of checks the gate reran by their failing test files only, [`rerunFiles`](verification.md#rerun-only-the-failing-test-files-rerunfiles)); once per finished run, from `ChecksService` ([verification](verification.md)) | How often does oIDE run a project's own checks on an agent's work, how many checks do projects declare, how often do they pass, fail, time out or get cancelled, how often a failure looks like an overloaded machine rather than the code, how long runs wait for the machine, how many only passed on a rerun (flaky), and how many reruns ran only the failing test files? Never the check names, commands, exit codes or output. |
| `pr_checks_opened` | main | none (the URL is never sent) | Do people open a PR's CI checks from the tile's CI indicator? |
| `chat_link_opened` | main | `asked` (the site was off the allow-list, so main showed Open link? and the person confirmed), from `shell.openLink`; nothing when declined | Do people follow links from the chat to the system browser, and how often to a site off the allow-list? Never the URL or its host. |
| `worktree_delete_failed` | main | `holder` [docker, editor, terminal, node, unknown] | How often can a worktree folder not be deleted, and what kind of program holds it? Never the program's name or any path. |
| `worktree_delete_retried_ok` | main | `attempts` (count bucket) | Does the background retry finish removing those folders, and after how many tries? |
| `agent_mode_changed` | main | `from` [permission modes, unknown], `to` [permission modes] | Do people change an agent's permission mode after it started (Focus header menu, Shift+Tab), and between which modes? |
| `compact_requested` | main | none | Do people compact context by hand? |
| `slash_command_used` | main | `command` [built-in CLI commands, other] | Which built-in slash commands are used? Skills, plugin and MCP commands are `other`. |
| `plan_feedback_sent` | main | `comments` (count bucket), `has_note` | Do people comment on an agent's plan in the Plan tab (select text, Comment, Send), and how many comments at once? Never the comments, the quoted plan text or the note. |
| `attachments_sent` | main | `where` [spawn, message], `images`, `files` (counts) | Do people attach images and files? |
| `file_search_used` | main | `kind` [name, content, replace], `results` (bucket), `queries`, `regex`, `engine` [git-grep, scan, mixed] | Is Files search used and does it find anything? One event per run of keystrokes. |
| `files_markdown_view` | renderer | `view` [preview, edit], `via` [button, shortcut], `file` [markdown, svg] | Do people read Markdown and SVG files in the Files preview, or switch to editing beside it, and how? Sent on a switch only (opening a file in the preview by default sends nothing). Never the path or the content. |
| `files_image_opened` | renderer | `format` [png, jpeg, gif, webp, avif, bmp, ico, svg] | Do people open images in the Files viewer, and which formats? Once per tab (switching back to it sends nothing). Never the path, name, size or content. |
| `files_image_edited` | renderer | `source` [raster, svg], `format` [png, jpeg, webp, ico], `cropped`, `resized`, `converted`, `optimized`, `target` [copy, replace] | Are the Files image tools used (crop, resize, convert, optimize for web), to which format, and do people save a copy or replace the original? One event per successful save. Never the path, file name, sizes or content. |
| `files_diff_view` | renderer | `view` [off, unified, split] | When a changed file opens on its changes in Files, do people read them unified, side by side, or switch to the plain editor? Sent on a switch only (opening a changed file on its changes sends nothing). Never the path or the content. |
| `files_opened_from_outside` | main | `source` [shell (a double-click or Open with in the file manager, the command line, a macOS Dock drop), dialog (Files › Open file…)], `kind` [javascript, typescript, html, css, markdown, other], `in_project` (inside a project or agent worktree, or a loose file); one per opened file | Do people open files in oIDE from outside the app, which kinds, and inside a project or not? Never the path, the name or the content. |
| `files_dependency_upgrade` | renderer | `bump` [major, minor, patch, prerelease], `via` [click, menu] | Do people use the newer-version hints in package.json to start an upgrade agent, and for which size of upgrade? Sent when a hint (or its context-menu item) opens Spawn. Never the package name, its versions, the path or the content. |
| `files_problem_fix` | renderer | `via` [row, all, editor, editor_all], `severity` [error, warning, info, hint], `problems` (count bucket) | Do people hand language-server problems to an agent ("Fix with an agent"), from where, one problem or a whole file, and how severe are they? Sent when Fix with an agent opens Spawn. Never the messages, codes, sources, the path or the content. |
| `file_managed` | main | `action` [create_file, create_folder, rename, copy, move, delete], `crossCheckout` (copy / move only) | Do people manage files from the Files tree, and which actions? One event per successful action; never a path or name. |
| `script_run` | main | `runner` [npm, pnpm, yarn, bun, deno, composer, make, just, cargo, go, dotnet, gradle, maven, python] | Do people run project scripts from Files › Run, and for which kinds of project? One event per `terminal.runScript` that started; never the script name, its command line or the folder. |
| `language_server_started` | main | `language` [typescript, python, rust, go, c_cpp, css, html, json, yaml, shell, other], `outcome` [running, not_installed, failed] | Do the Files editor language servers start for people, for which languages, and how often is the server simply not installed? One event per start attempt (`services/lsp/language-servers.ts`, [ADR 0019](../../adr/0019-language-servers-in-main-with-a-monaco-bridge.md)); `language` is the built-in Languages extension's language from a fixed list, any other extension's is `other`. Never the server command, the extension id, paths or file contents. |
| `language_server_install` | renderer | `choice` [install, declined], `via` [prompt, menu] | When a language server is not installed, do people let oIDE install it, or say Don't ask again (`declined`)? `prompt` is the Files toast that asks once per language, `menu` the tab bar's server menu (Install only). Dismissing the toast (×) is not an answer and sends nothing. Never the server, its install command, paths or the language. |
| `artifact_created` | main | `kind` [design, doc, whiteboard, board], `location` [repo, app_data] | Do people make artifacts in oIDE (New artifact › Create, `artifacts.create`) more than they import them (compare with `artifact_imported` and `artifact_retrieval_started` with `trigger: import`), which kinds, and do they keep them in the repo or personal? Artifacts made by agents through MCP are not counted. Never the title or project. |
| `artifact_imported` | main | `source` [link_content, file, files, folder], `kind` [design, doc, whiteboard, board], `linked`, `format` [html, react, svg, markdown, excalidraw, kanban], `files` (count bucket, multi-file imports) | How do people bring artifacts in (pasted content, one exported file, several picked files, a folder), which kinds, and how many are React? `link_content` is pasted content, with a link when `linked` (without one only when replacing an old import whose link is no longer accepted). `files` and `folder` come from `artifacts.importFiles` ([ADR 0014](../../adr/0014-multi-file-artifacts-retrieved-by-agents.md)); `format` is the entry file's. Never the link, title, paths or content. |
| `artifact_import_refused` | main | `reason` [no_content, bad_link, wrong_kind, too_large, stub_content, bad_path, other] | Why are imports (`artifacts.import`, `importFiles`, `importLink`) refused before anything is created? `too_large` covers the file count and sizes, `bad_path` a file name an artifact can't hold. Observed through the router's `observeFailure` (codes and Zod issue paths only, never the input). |
| `artifact_retrieval_started` | main | `trigger` [import, update, retry], `kind` [design, doc, whiteboard] | How often do people have an agent retrieve a linked claude.ai artifact (a new link, Update, Retry)? Sent by the retrieval service (`services/artifact-retrieval.ts`) once the agent is queued. Never the link, title or agent. |
| `artifact_retrieval_finished` | main | `trigger` [import, update, retry], `outcome` [ready, failed, cancelled, agent_stopped], `kind`, `files` (count bucket) | Do agent retrievals work? `failed` is the agent's own "can't read it" or files oIDE refused; `agent_stopped` an agent that ended or was removed first. Never the agent's reason text, the link or file names. |
| `artifact_thumbnail_rendered` | main | `outcome` [ok, failed, timeout], `duration_ms`, `react` (boolean) | How long does main take to snapshot a design for its Artifacts card (once per version), and how often does it fail or time out? One per snapshot taken (`ArtifactThumbnails`, `services/artifact-thumbnails.ts`); cached thumbnails send nothing. Never the artifact, its title, files or the image. |
| `artifact_host_answered` | renderer | `decision` [once, always, deny] | Do artifact previews need web assets (fonts, images, scripts from other sites), and when oIDE asks, do people allow a site once, always, or deny it? One per answer in a preview's "Allow this site?" bar (`HostPrompt.tsx`, [ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)). Never the host, the artifact or its URL. |
| `board_changed` | main | `by` [user, agent], `area` [cards, comments, columns, properties, agent_link, roles, blockers, sources, mixed], `ops` (count bucket) | Do people and agents work kanban boards together: who changes a board, what they change (cards, comments, columns, properties, agents started from a card: `agent_link`, column roles: `roles`, the GitHub issue sources: `sources`, or only which cards a card waits for: `blockers`), and how many changes go at once? `user` from `artifacts.boardApply` (observers), `agent` from the MCP `board_update` (`mcpArtifacts` in `services/core.ts`, [ADR 0022](../../adr/0022-kanban-boards.md)). Never the board, card titles, text, comments, column or property names. |
| `board_column_collapsed` | renderer | `role` [queue, in_progress, in_review, done, none] (the column's role, `resolveRoles`), `cards` (count bucket); once per collapse of a board column to a strip (`BoardView.tsx`), never on expand | Do long columns crowd kanban boards: do people collapse columns ([kanban-boards](kanban-boards.md#collapsing-columns)), which kind of column, and how many cards it holds? Never the board, the column name or its cards. |
| `board_card_approved` | main | `via` [move, button], `cards` (count bucket) | Do people approve kanban cards for agents to pick up ([ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md)), by moving them into the queue column (`move`, from the `approved` list `artifacts.boardApply` returns) or with the Approve button (`button`, `artifacts.boardApprove`: after a change, or on a card already there), and how many at once? From the observers. Never the board, card ids or titles. |
| `board_card_images_added` | main | `images` (count bucket) | Do people paste screenshots into kanban card descriptions to show agents what they mean ([kanban-boards](kanban-boards.md#images)), and how many at once? From the observers, when `artifacts.boardApply` carries images. Never the board, card ids, image names or bytes. |
| `board_card_followed` | main | `step` [in_progress, in_review, done, discarded, re_verified (one line for a Verified again after only main was merged in, or for a re-verify on its own, instead of the agent's summary)], `moved` | Do kanban cards follow their agents without anyone moving them (kanban-boards.md › Cards follow their agents): how often oIDE moves a linked card to in progress, in review (on the submit, or when the verification gate ends with the gate on) or done, or notes that its agent was discarded, and how often the card was already there or further along (`moved` false)? From `BoardFollowService` (`services/board-follow.ts`), once per card per step. Never the board, card ids, titles, comments, column names or the agent's summary. |
| `board_change_reached_agent` | main | `kind` [stop_offered, stopped, changes_sent, landing_refused], `autopilot` | Do board changes reach the running agent (kanban-boards.md › Board changes reach the agent): how often does closing or deleting a card with a live agent offer to stop it (once per agent), how often is it stopped, how often does a person send a changed card to its agent, and how often is landing or auto-merge refused because the card is in Won't do? From `artifacts.boardApply`, `agents.stopForCard`, `agents.sendCardChanges` and `GitService` (once per refused landing or turned-off auto-merge). Never the board, card ids, titles, bodies, column names or the message. |
| `board_plan_started` | main | `context` (CountBucket), `source` [header, agent_panel], `images` (CountBucket), `replaced` [none, idle, stopped] | Do people turn a goal into cards with Plan with an agent (kanban-boards.md › Plan with an agent), how many files or artifacts do they give it as context, does the board Agent panel's pointer send people there (`source`: the board header's button, or the one in the Agent panel's empty state; `artifacts.planBoard { source }`, default `header`), how many screenshots do they paste or attach to the goal (`images`: image attachments only), and how often does planning end the board's live conversation (`replaced`: an idle one, or one stopped mid-turn with Stop and plan)? Never the goal, the paths, the board's title, or the images, their names or sizes. |
| `board_plan_refused` | main | `reason` [op, column, not_own, board] | How often does main refuse a planning agent's board_update, and which rule did it break (an operation other than adding cards, a column other than the plan column, a card it did not add, the board's columns or properties)? Never the cards or the message. |
| `card_proposed` | main | `by` [builder, reviewer], `outcome` [card, comment, existing] | Do agents file the problems they find on the way as Proposed cards (`propose_card`) instead of fixing them in the wrong branch: who files them, and how often is the problem already on the board (`comment`: on a proposed card with a close title; `existing`: one is already approved or in work, nothing written)? From `mcpArtifacts.proposeCard` (`onCardProposed` in `services/core.ts`, [kanban-boards › Found on the way](kanban-boards.md#found-on-the-way)). Only builders have the tool today; `reviewer` is kept for when reviewers get it (ADR 0034 keeps them read-only). Never the title, why, evidence, the card or the board. |
| `artifact_agent_started` | main | `kind`, `mode` | Do people work on artifacts with an agent in the open view (Artifacts › Agent panel), on which kinds, in which mode? Never the direction text or the artifact's title. |
| `artifact_committed` | main | `kind`, `files` (count bucket), `with_agent` | Do people commit an artifact agent's work on a repo artifact (Wall tile, Agent panel), and how many files at once? Never the title, the folder, the branch or the commit message. |
| `artifact_agent_message` | renderer | `kind`, `feedback` (number of preview comments sent), `has_text` | Do people point at the preview to give an artifact agent feedback, and how many comments at once? Never the comments, the selectors or the element text. |
| `agent_model_changed` | main | `model` (family), `effort` (or `default`), `artifact_agent` | Do people switch a running agent's model or effort (Artifacts › Agent panel), and to what? Never a custom model's id. |
| `project_added` | main | `method` [open, init, clone, create], `source` [url, github] (clones only) | How do people start projects: open a repo, initialise git in a folder, clone (typed URL or their GitHub list), or create a new repository? From `projects.open` / `initFolder` / `clone` / `create`; a cancelled picker or clone sends nothing. Never the path, URL, host, repository or folder name. |
| `project_removed` | main | `delete_files` (Remove & delete rather than Remove), `deleted` (the folder went to the trash) | Do people remove projects from oIDE only, or remove and delete the folder too (Projects sidebar › right click), and does moving the folder to the trash go through? From `projects.remove` / `projects.delete`. Never the path, the name or the error. |
| `project_add_failed` | main | `method` [open, init, clone, create], `reason` [not_a_repo, auth, not_found, network, exists, no_identity, forbidden_path, other] | Why do new projects fail, so the dialog can explain it better? Observed through the router's `observeFailure` (the `IpcError` reason only, never git's message or the input). |
| `extension_installed` | main | `extension` (official index id), `source` [marketplace, builtin] | Which marketplace extensions are installed? Never folder, git or custom-index ones. |
| `setting_changed` | main | `key` (allow-listed key, `TELEMETRY_SETTING_KEYS`; includes `ui.filesLegendHidden`, the Files legend's ×, `editor.npmVersions`, Privacy › Show newer npm versions, `editor.autoSave`, Editor › Auto save, `agents.agentsCanStartAgents`, ADR 0027, and `agents.verification.checks`, `agents.verification.reviewer`, `agents.verification.maxRounds`, `agents.verification.reviewerCli`, `agents.verification.reviewerOrder` and `agents.verification.rerunFailedChecks` (Settings › Agents › Verify work before review: the project's checks, the independent reviewer, the most send-backs in a row, which CLI reviews, the order Another CLI tries the CLIs in, rerun a failed check once; [verification](verification.md#the-verification-gate)), `agents.landing.mode` (Settings › Projects › How work lands, any project; never the project id or the mode, which `landing_mode_changed` carries), `agents.landing.openPr` (the global switch from before the landing mode, no longer changeable), `agents.landing.autoMerge` (Settings › Projects › Ask the forge to merge verified pull requests, any project; never the project id), `agents.landing.localMerge` (Settings › Projects › How work lands › Merge into main › And push main, any project; never the project id), `agents.landing.keepCurrent` (Settings › Agents › Keep waiting branches current with main), `agents.autopilot.usageCeiling`, `agents.autopilot.startsPerDay`, `agents.autopilot.reviewWip`, `agents.autopilot.maxTokens`, `agents.autopilot.maxHours`, `agents.autopilot.budgetHandStarted` (these three are its budget per card) `agents.autopilot.holdWhileMainFails` and `agents.autopilot.fixMain` (Fix main on its own, any project; never the project id) (Settings › Agents › Autopilot, [autopilot](autopilot.md)), `antigravity.cliPath` / `defaultMode` / `allowBypass` / `extraFlags` / `defaultModel` and `spawn.defaultProvider`, ADR 0030, and the same five `codex.*` keys, ADR 0040) | Which settings do people change? Do people close the Files legend? Never the value; once per key per 10 s. |
| `cli_unknown_event` | main | `event_type` (`type/subtype` of the CLI), `count` | Which CLI events does oIDE not understand yet? Top 5 every 30 min. |
| `wall_promo_clicked` | renderer | `promo` [marketplace, product_hunt, discord] | Do people act on the Wall's rotating promo card (oIDE's own promos, not ads: Marketplace, Product Hunt, Discord), and on which one? One per click on the card's button, badge or invite; the 30-minute rotation and the dots send nothing. Never the URL. |
| `agent_renamed` | main | `archived`, `was_auto_title` | Do people rename agents after Spawn (or after the agent named itself), and archived ones? Never the old or new title. |
| `agent_goal_edited` | main | `title_remade` | Do people correct the goal of a queued agent before it starts (Focus › Edit goal), and was its title still a stand-in from the goal? Never the goal or title. |
| `agent_run_again` | renderer | `from` [archived, error, stopped, other] | Do people start an agent again with the same goal (Focus › Run again), and from which state? Never the goal. |
| `focus_transcript_copied` | renderer | `events` (bucket), `archived` | Do people copy an agent's transcript out as Markdown, and how long are those transcripts? Never the text. |
| `focus_transcript_find` | renderer | `results` (bucket) | Is Find in transcript used in Focus, and does it find anything? One per find session (when the bar closes); never the query. |
| `focus_worktree_action` | renderer | `action` [copy-branch, copy-path, reveal, open-files] | Which of the Focus header's worktree actions are used? Never the branch or path. |
| `wall_search_used` | renderer | `results`, `agents` (buckets) | Do people search the Wall to find an agent, and how many tiles match? At most once per distinct non-empty query per Wall visit, only after typing (a remembered query sends nothing); never the query. |
| `notifications_snoozed` | renderer | `duration` [1h, 4h, tomorrow, off] | Do people use Do not disturb for agent notifications (status bar bell), and for how long? |
| `shortcuts_overlay_opened` | renderer | `via` [key, command] | Do people open the keyboard shortcuts overlay, with `?` or the command bar? |
| `tip_closed` | renderer | `tip` (`TIP_IDS`, the ids in [design-system › Current tips](design-system.md#current-tips)), `how` [dismissed, acted, gone] | Do the one-time teaching tips work: do people read and close them (×, Got it, Esc), act on what they point at (click the anchor), or does the thing go away first? Once per tip, ever (once more after Show tips again, `tips_reset`). Never the tip text. |
| `tips_reset` | renderer | `seen` (0 to the number of `TIP_IDS`) | Do people ask to see the one-time teaching tips again (Settings › Appearance › Show tips again), and after seeing how many? One per click that saved. |
| `spawn_dock_used` | renderer | `action` [minimize, restore, discard] | Do people minimize the Spawn dialog to the status bar dock while writing a goal, and do they come back to the draft or discard it? Never the goal. |
| `command_palette_used` | renderer | `command` [built-in command ids] | Which built-in command bar commands are used? |
| `perf_summary` | renderer | `window_min`, `ipc_samples`, `ipc_p50_ms`, `ipc_p95_ms` (1 in 10 calls), `long_tasks`, `memory` (bucket), `wall_render_ms`, `wall_agents` (bucket) | Is the UI fast? After 10 min, then every 30 min. |

Session data (`identify`, once per run): `app_version`, `channel`, `os`, `os_version`, `arch`,
`electron`, `dev`, `country` (the OS region setting, ISO 3166 alpha-2, from
`app.getLocaleCountryCode()`; left out when empty), `cli_version`.

### Which version each user runs

The app version reaches Umami three ways, so it can be read from whichever view fits the question:

- **Per user (install):** session data `app_version`, set once per run. In Umami: the website's
  **Sessions** tab, open a session for its properties, or the session **Properties** view to break
  sessions down by `app_version`. Each install is one session (the install id is Umami's distinct id),
  so this answers "how many installs run which version".
- **Per launch:** the `app_started` event's `app_version` property. In Umami: **Events › Properties**,
  event `app_started`, property `app_version`. Counts launches, so heavy users weigh more; use it for
  adoption over time and to filter start-up time by version.
- **Errors:** every error report carries the version as `release`.

Release builds send on hostname `oide`, unpackaged runs on `oide-dev` (session data `dev: true`), so
filter on hostname `oide` to leave out development builds.

## Errors

Reported (when "Send crash and error reports" is on): main uncaught exceptions and unhandled
rejections, renderer `window.onerror` and unhandled rejections (`lib/telemetry.ts`), screen error
boundaries (through `app.reportError`), renderer process gone, child processes gone, extension host
failures (never the extension's name), and agent errors as `AgentError` with the code only (never the
CLI's message). Benign browser notices that reach `window.onerror` are never reported
(`lib/benignErrors.ts`): Chromium's "ResizeObserver loop completed with undelivered notifications"
(and its older "limit exceeded" form), raised when a ResizeObserver callback changes layout, as the
Focus transcript and terminals do while they measure. Scrubber: `apps/desktop/src/main/telemetry/scrub.ts`, on top of the log redactor
(`reliability/redact.ts`):

- name: identifier characters only;
- message: secrets and token shapes, then every URL, email, quoted string, absolute and relative
  path, file name, UUID, long hex or base64 run, IP address, the OS user name and the machine name are
  replaced with placeholders; at most 500 characters;
- stack: only frames inside the app bundle, as `/out/main/index.js:12:5` (the form Umami parses),
  behind a first line rebuilt from the scrubbed name and message.

`scrub.test.ts` fuzzes 2000 seeded inputs (Windows and POSIX paths, home folders, UNC, `file://`
URLs, emails, URLs with queries, hex, base64, JWT, `sk-ant-` and `ghp_` tokens, quoted names, IPs)
and asserts none of the sensitive parts survive.

## Performance

Web vitals per screen visit as Umami `performance` payloads (FCP, LCP and TTFB of the first screen;
CLS and INP of every visit), cold start in `app_started`, spawn-to-first-output and run duration in
`agent_finished`, and `perf_summary` (IPC round trips, long tasks, JS heap, Wall render time with the
agent count).

## Adding an event

1. Add it to `TELEMETRY_EVENTS` with `from`, the product question and a strict `props` schema
   (enums, booleans, bounded numbers, buckets; never a free string). The catalogue test refuses
   properties that accept free text.
2. Emit it: in main from `telemetry/observers.ts` (IPC commands, agent events, emitted events) or
   `telemetry.track(...)`; in the renderer only for `from: 'renderer'` events, over `telemetry.track`.
3. Add it to the table above (a test checks every catalogue event is listed here).
4. Add a unit test that the observer emits it with only allowed values.

## Forks and builds

The endpoint is a build-time default in `packages/protocol/src/distribution.ts`
(`OFFICIAL_UMAMI_HOST`, `OFFICIAL_UMAMI_WEBSITE_ID`), injected by `electron.vite.config.ts`:

- `OIDE_UMAMI_HOST=https://stats.example.org OIDE_UMAMI_WEBSITE_ID=<uuid> pnpm build`: your own Umami;
- `OIDE_UMAMI_HOST= pnpm build` (empty): telemetry compiled out. No question, switches disabled with
  "This build of oIDE has no telemetry endpoint", no network session.

The host must be an https origin without a path or credentials (`telemetryTarget()`).

Web mode ([web-mode](web-mode.md), the Node web server and the Docker image) starts no telemetry
service at all: no question, no events, no error reports, no crash reports (`telemetry.status` answers
unavailable). Adding it there would need its own decision (who consents for a shared server).

## The website is separate

getoide.com loads Umami's `script.js` (page views and the home page's click events) and `recorder.js` (session replay) from the same server under
its own website id, set in `docs/site/.vitepress/config.ts` ([docs site](docs-site.md)). None of
the rules above apply to it, and its data is never joined with the app's: different website id, no
install id. It is disclosed in `PRIVACY.md` and `docs/site/guide/privacy.md`.

## Testing

Unit: `packages/protocol/src/telemetry.test.ts` (catalogue, buckets, endpoint, settings migration),
`packages/store/test/settings-privacy.test.ts`, `apps/desktop/src/main/telemetry/*.test.ts` (consent
gating, scrubbing, payloads, batching and backoff with a fake transport, observers),
`components/TelemetryConsent.test.tsx`. E2E: `apps/desktop/e2e/telemetry.spec.ts` with
`OIDE_TELEMETRY_SINK=<file>` (unpackaged builds only): main writes each request to the file instead of
the network. No test uses the real network.

## Hooks still to add

- Review screen actions (Send feedback, Viewed) and Artifacts (create, give to an agent) are not
  instrumented yet; add catalogue events when there is a product question for them.
- Interrupted agents (Resume after a restart or crash) could get an `agent_resumed { reason }` event.
