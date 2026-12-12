# oIDE wiki: index

The product knowledge base for oIDE, maintained by the agents that build it (see the "wiki" section
of [CLAUDE.md](../../CLAUDE.md)). Sources live in [raw/](raw/); history lives in [log/](log/README.md),
one file per entry (entries up to 2026-11-27 are in the frozen [log.md](log.md)).

## Sources (raw, immutable)

- [raw/build-brief.md](raw/build-brief.md): the architecture and build brief (M0 to M7, stack, constraints).
- [raw/design/](raw/design/): the Mission Control design screens (Main, Focus, Spawn, SourceControl, Review, Artifacts, Marketplace, Files, Settings).
- [raw/design/website/](raw/design/website/): the first oIDE Website design (home page top, middle, bottom and phone; `site.css`).
- [raw/design/website-2026-11-27/](raw/design/website-2026-11-27/): the current oIDE Website design, the "Developer Cowork" copy (Main, Direct, Features, More, Phone; `site.css`).
- [raw/claude-cli-help-2.1.325.txt](raw/claude-cli-help-2.1.325.txt): `claude --help` of the CLI version oIDE was first built against.

## Overview

- [pages/overview.md](pages/overview.md): what oIDE is, who it is for, the core loop.
- [pages/constraints.md](pages/constraints.md): the hard rules from Anthropic's terms and what they mean in code.
- [pages/architecture.md](pages/architecture.md): process model, packages and how they connect.
- [pages/milestones.md](pages/milestones.md): M0 to M7 with gates and current status.
- [pages/open-questions.md](pages/open-questions.md): open questions and risks, with defaults and findings.
- [pages/design-system.md](pages/design-system.md): colours, type, spacing, components from the canvas.

## Packages

- [pages/protocol.md](pages/protocol.md): the Zod contract (IPC, events, manifest, `.oide/`).
- [pages/agent-supervisor.md](pages/agent-supervisor.md): AgentDriver, stream-json, supervisor, queue.
- [pages/cli-integration.md](pages/cli-integration.md): verified CLI flags, event shapes and fallbacks.
- [pages/claude-accounts.md](pages/claude-accounts.md): several Claude Code accounts (one `CLAUDE_CONFIG_DIR` each): Settings list, Spawn picker (only with 2+), per-account plan usage in the status bar, sign-in per account; the user picks, never automatic failover.
- [pages/codex.md](pages/codex.md): Codex agents: the user's own `codex` over its own app-server protocol (ADR 0040): what was checked on codex 0.172.0, finding codex and its sign-in, launch and refusals, modes as approval policy and sandbox, notifications → events, permissions with Claude Code's tool names, feature parity, the real-recording fixtures, what is not verified.
- [pages/antigravity.md](pages/antigravity.md): Antigravity agents: the user's own `agy` over the Agent Client Protocol (ADR 0030): finding agy and its models, sign-in through agy, launch and refusals, session/update → events, permissions through oIDE's prompts, feature parity, the real-recording fixtures, what is not verified.
- [pages/subagents.md](pages/subagents.md): SubagentTracker and what each subagent view is built from.
- [pages/mcp-server.md](pages/mcp-server.md): oIDE's MCP server (permission prompt, submit_for_review, artifacts).
- [pages/git-worktrees.md](pages/git-worktrees.md): worktree manager, diffs, overlaps, merge, cleanup.
- [pages/storage.md](pages/storage.md): node:sqlite schema, migrations, `.oide/` files, keychain.
- [pages/extensions.md](pages/extensions.md): manifest, extension host, API, risk labels.
- [pages/marketplace.md](pages/marketplace.md): the static index, install flow, Add custom.
- [pages/artifacts.md](pages/artifacts.md): local artifacts, kinds, versions, MCP tools, claude.ai import rules (never without content), React design preview.
- [pages/kanban-boards.md](pages/kanban-boards.md): kanban boards (artifact kind `board`): the `board.json` model, board operations shared by the UI and agents (`board_read` / `board_update`), Start an agent from a card, access rules, 200 kept versions; column roles (queue, in progress, in review, done), Blocked by, a person's approval of queue cards kept in oIDE's database (ADR 0037), and screenshots pasted into card descriptions (stored as `images/<sha256>` files of the board, sent to agents by `board_read`).
- [pages/desktop-shell.md](pages/desktop-shell.md): Electron main, preload bridge, renderer shell, keymap.
- [pages/app-menu.md](pages/app-menu.md): the native macOS menu bar (oIDE, File, Edit, View, Agent, Window, Help): items, shortcuts that follow Settings › Keys, how items reach the window; no menu bar on Windows/Linux.
- [pages/windows.md](pages/windows.md): several windows on one profile: how to open them, what is shared and what is per window, the active window.
- [pages/web-mode.md](pages/web-mode.md): oIDE in a web browser: the plain-Node web server (`apps/desktop/src/server`), HTTP + SSE bridge, browser-side dialogs, and the docker-compose setup (nginx basic auth from `OIDE_WEB_USER` / `OIDE_WEB_PASSWORD`, `OIDE_WEB_AUTH=false` to turn it off).
- [pages/verification.md](pages/verification.md): the verification gate. Measured checks: oIDE runs the project's `.oide/checks.json` commands in an agent's worktree (commands from the main checkout, accepted by a person on this machine, output as plain text, a worktree fingerprint for "changed since"; ADR 0033). Reviewer agents: Request a review starts an independent, read-only Claude Code reviewer on the builder's branch that hands one verdict (pass / fail, findings by severity); read-only layers, `review_diff` / `submit_verdict`, where findings go, life of a review; a verdict never merges anything (ADR 0034). The verification gate itself: on submit, checks then an optional reviewer, failures sent back to the agent, at most 3 rounds, until Verified or handed over; the user can take over at any time; plan limits respected; Verified is evidence, not proof (ADR 0035). Landing: Settings › Projects › How work lands, one choice per project (Manual by default; Pull request opens the PR or pushes to the open one once work is Verified; Merge into main merges it into main and pushes once the checks pass on main merged in), under ADR 0038's conditions.
- [pages/security.md](pages/security.md): hardening, trust, bypass guard rails, credential test.
- [pages/reliability.md](pages/reliability.md): crash isolation, rotating redacted logs, opt-in local crash reports, DB recovery, Windows cleanup, diagnostics.
- [pages/telemetry.md](pages/telemetry.md): opt-in Umami usage analytics and error reports from main: consent, event catalogue, never-sent list, scrubbing, adding an event, forks.
- [pages/testing.md](pages/testing.md): Vitest, fake-claude fixtures, Playwright e2e.
- [pages/packaging.md](pages/packaging.md): electron-builder, CI matrix, updates, signing.
- [pages/video-voices.md](pages/video-voices.md): the voice-over of an exported video: Kokoro-82M (Apache-2.0) on the CPU, the ten-voice catalogue in `@oide/protocol`, the `speak.mjs` helper only the video agent runs (one WAV per line + `timings.json`), the bundled Ogg samples and `pnpm voice-samples`, licence.
- [pages/video-export.md](pages/video-export.md): export a design as a short product video made by an agent on the Wall (ADR 0052): `VideoExportOptions`, the scratch folder layout, the motion-design brief, numbered takes, follow-ups, `artifacts.exportVideo`, Remotion licence.
- [pages/whats-new.md](pages/whats-new.md): the dismissable What's new dialog after an update: the bundled CHANGELOG.md, which versions it shows, when it is recorded as seen.
- [pages/file-associations.md](pages/file-associations.md): oIDE as the editor for .js/.ts/.html/.css/.md: the optional Windows installer default, macOS/Linux registration, how files reach the window, loose files outside projects as single-file roots.
- [pages/release-pipeline.md](pages/release-pipeline.md): release-please release PRs, Conventional Commit PR titles, draft release, per-OS installer builds and automatic publishing to GitHub Releases; one-time repo setup.
- [pages/docs-site.md](pages/docs-site.md): the VitePress docs site and its home page from the oIDE Website design: layout switch, scoped design CSS, light/dark without hydration mismatch, self-hosted fonts, download cards.

## Screens

- [pages/screen-wall.md](pages/screen-wall.md): Mission Control wall (Main): tiles per status, inline permission / reply / review, subagent chips, compact confirm, J/K/N/Y/D keys; Archived agents, Interrupted, pull request lifecycle, reload rehydration.
- [pages/screen-focus.md](pages/screen-focus.md): Focus: virtualized paged transcript, subagent views by parentToolUseId, pinned permission prompt, composer with / commands and artifacts, inspector (Plan, Subagents, Changes, Artifacts, Terminal).
- [pages/new-project.md](pages/new-project.md): New project dialog: open a folder (git init a plain one), clone (URL, owner/repo, your GitHub repos via gh; progress, cancel), new repository; SEC-08 locations, clone URL rules, first commit.
- [pages/screen-spawn.md](pages/screen-spawn.md): Spawn agent: fields → AgentSpec, Agent CLI picker (Claude Code / Antigravity / Codex), presets and model slots, Bypass rules, CLI feature gating.
- [pages/screen-source-control.md](pages/screen-source-control.md): Source control: project cards (sync, Commit…, agent worktrees, PR state, recent commits), Ready to review, overlap heads-up, unpushed notice; shared git store.
- [pages/autopilot.md](pages/autopilot.md): Autopilot dispatch (ADR 0039): the board starts agents for cards a person approved; eligibility, order, the start (approval spent first, goal of approved text only, never Bypass), the governor (slot, rate limit + margin, usage ceiling, pace, daily cap, review limit, Pause) and its hold reasons, the local switch, IPC, UI, telemetry.
- [pages/schedules.md](pages/schedules.md): Schedules (ADR 0039 amendment): a saved Spawn plus a time rule (daily, chosen weekdays, every N hours) that starts an agent while oIDE is open; next-run maths and DST, missed runs skipped not caught up, one live run, the shared governor and its 30 minute window, sleep, wake and clock changes, never Bypass, trusted only, IPC, UI, telemetry.
- [pages/human-paths.md](pages/human-paths.md): paths that always need a person (Autopilot gate): built-in, global and project patterns (add-only), the gitignore-style matcher, the `package.json` scripts trigger, `AgentSummary.needsPerson` and `needsPerson()`.
- [pages/screen-review.md](pages/screen-review.md): Review changes: custom unified diff with inline comments, Monaco split view, Viewed, summary and checks, Send feedback / Open PR / Merge locally (predicts conflicts first; "Ask agent to resolve" sends them back to the agent), J/K and ]/[ keys.
- [pages/screen-files.md](pages/screen-files.md): Files: lazy per-project trees with checkout menus and agent markers, one Monaco editor (local, lazy) with language servers (hover, completions, definitions, references, diagnostics), agent banner, history, Mentioned in, newer npm versions inline in package.json with a click-to-upgrade agent.
- [pages/screen-artifacts.md](pages/screen-artifacts.md): Artifacts: grid by kind / scope / search, sandboxed previews, Open with editor, Give to an agent, history with view and restore, Import from claude.ai, New artifact.
- [pages/screen-marketplace.md](pages/screen-marketplace.md): Extension marketplace: categories, list and detail, install consent, updates, Add custom (URL, import, command/JSON, folder/git).
- [pages/screen-usage.md](pages/screen-usage.md): Usage (status bar › Tokens today): tokens and agent sessions per day/week over 7 days, 30 days or a year, by project and model, when sessions start, and facts about how you work; all measured locally.
- [pages/screen-settings.md](pages/screen-settings.md): Settings, grouped Agent CLIs / Work / App: Claude Code (tabs CLI & accounts and Models: presets, versions, your models), Antigravity, Codex, Agents, Techniques, Permissions, Projects, shortcuts, accent, privacy; save-on-change rules and `.oide/` load errors.

## Reviews

- [pages/review-design.md](pages/review-design.md): design conformance review (2026-11-24): renderer vs the canvas per screen, 0 blocker / 5 major / 21 minor, with evidence and the file to fix.
- [pages/review-security.md](pages/review-security.md): security review (2026-11-24): 2 critical, 5 high, 9 medium, 11 low findings, PoC tests in `test/security/` (`it.fails` until fixed) and the concrete fix for each.
- [pages/review-conformance.md](pages/review-conformance.md): brief conformance and gates review (2026-11-24): traceability matrix per brief table, gate results (M1 passed with the real CLI 2.1.325), 1 blocker / 5 major / 10 minor; tests in `test/conformance/`.
- [pages/review-publication.md](pages/review-publication.md): publication readiness review (2026-11-25): secrets and personal data in tree and history (none secret), licensing and notices, trademark and npm scope, public-doc accuracy, repo hygiene, and the owner's pre-publish checklist.

## Queries

- [pages/software-factory-gap.md](pages/software-factory-gap.md): query (2026-12-01): the biggest missing feature for a software factory. oIDE station by station, the competition that day with sources, why a verification gate comes first, a sketch of "Autopilot" (gate, dispatch from a board, landing), the decisions it needs, and the 17 tickets it was split into with the principles they settled; nothing built or decided.

## Decisions

- [../adr/](../adr/): ADRs. 0001 node:sqlite, 0002 TS-source packages, 0003 @lydell/node-pty, 0004 artifact versions as numbered snapshots, 0005 whiteboards as a read-only render in v1 (since overtaken: Excalidraw is now embedded as the editor, see [screen-artifacts](pages/screen-artifacts.md)), 0006 pull requests through `gh` from main, 0007 plan usage meters from rate-limit events, 0008 extension language servers deferred (superseded by 0019), 0009 extension artifact types use the existing storage kinds, 0010 merged and discarded agents are archived, not deleted, 0011 opt-in telemetry with Umami, sent from main, 0012 worktree folders deleted by oIDE (fs.rm + prune), not `git worktree remove` (git follows junctions), 0013 React designs run in a bundled offline runtime, 0017 artifact agents work in an empty folder and edit one artifact over MCP (amended 2026-12-07: their home is the artifact's Agent panel, not the Wall), 0018 updates download in the background and install on quit by default, 0019 language servers run in main behind a small Monaco bridge (trusted projects only), 0020 the common language servers (TS/JS, CSS, HTML, JSON, YAML) ship with oIDE and run with the user's Node.js, 0021 several Claude Code accounts, one `CLAUDE_CONFIG_DIR` each, picked per agent, 0022 kanban boards are an artifact kind changed through shared operations (user and agents), newest 200 versions kept, 0023 TypeScript 7 type-checks the repo; `.pnpmfile.cjs` gives typescript-eslint TypeScript 6 and the bundled language server TypeScript 5.9, 0024 Max running applies per Claude Code account (supersedes that part of 0021; amended 2026-12-10: one limit for the whole computer), 0025 web mode: a plain-Node web server for the browser, run by docker-compose behind nginx basic auth (see [web-mode](pages/web-mode.md)), 0026 artifact agents end their turns Ready for review, and repo artifacts are committed (only their folder) when the user asks, 0027 agents can start other agents through `agents_start` (one level, own project, capped mode, at most 8 live each; see [agent-supervisor](pages/agent-supervisor.md)), 0033 measured checks: oIDE runs the project's `.oide/checks.json` commands from the main checkout once a person accepted the list (see [verification](pages/verification.md)), 0034 reviewer agents give an independent read-only verdict that never merges anything (see [verification](pages/verification.md)), 0035 paths that always need a person: add-only pattern lists and a scripts trigger that keep work from ending Verified or landing on its own (see [human-paths](pages/human-paths.md)), 0036 the verification gate: check, review, send back, until Verified, bounded and cancellable by the user (see [verification](pages/verification.md)), 0037 board approvals are local and tied to the card's content: a person's approval of a queue card lives in oIDE's database, never in `board.json`, ends when the card leaves the queue and no longer holds once its title, body or blockers change (see [kanban-boards](pages/kanban-boards.md)), 0038 landing policy: what oIDE may publish on its own (open the PR once Verified, opt-in, local) and under which conditions (see [verification](pages/verification.md)), 0042 ADR numbers come from `pnpm adr:new` (highest number on main, origin/main, every local branch and the working tree, plus one) and `pnpm wiki:lint` refuses duplicates and `ADR NNNN` references to no file, 0046 direct design editing through a source map: previews mark each element with `data-oide-src` and oIDE writes a design's source itself for direct edits (see [artifacts](pages/artifacts.md)), 0050 gate batches: several submissions checked together on one stacked tree, what a batched pass means, who is never batched, and a pure planner that sizes the batch from the failure rate (see [verification](pages/verification.md)); 0019, 0022 and 0023 are frozen historic duplicates.
