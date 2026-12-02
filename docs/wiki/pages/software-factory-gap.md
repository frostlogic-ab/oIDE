# Query: the biggest missing feature for a software factory

Asked on 2026-12-01: "What is the biggest feature we are missing to make oIDE into a truly software
factory and beat the competition?" This page holds the answer, the evidence and a sketch of the
feature. **Nothing here is built or decided.** Competitor facts were read on 2026-12-01 and go stale
fast; each has its source at the end. Related: [overview](overview.md), [kanban-boards](kanban-boards.md),
[screen-review](screen-review.md), [screen-wall](screen-wall.md), [agent-supervisor](agent-supervisor.md).

## Answer

oIDE runs many builders and has one inspector: the user. Every piece of work stops for a person up to
four times (start it, answer its prompts, read its diff, land it), so output is capped by the user's
attention, not by Max running. The biggest missing feature is the **line** that takes the person out
of that per-piece path: a card the user approved on a board becomes a verified pull request on its
own, and the user is called only when a gate fails.

Its core is a **verification gate that oIDE runs itself**. Auto-start and auto-PR without it only
fill Ready for review faster. Working name: **Autopilot**.

## Where oIDE stands, station by station

The stations are the ones in Addy Osmani's factory diagram (queue, harness, automated checks, review
gate, deploy, feedback).

| Station | oIDE today | Missing |
| --- | --- | --- |
| Intent | A goal typed in [Spawn](screen-spawn.md); cards on a [board](kanban-boards.md) | Intake from GitHub Issues, Linear or Jira; schedules; event triggers (none in the code) |
| Queue | The board (Proposed, Approved, In progress, In review, Shipped). The supervisor's queue only orders agents that were already started | The board is passive. A card becomes work when the user clicks Start an agent; `agents_start` asks once per start ([ADR 0027](../../adr/0027-agents-start-agents.md): "Five tickets are five prompts"). No "blocked by" between cards |
| Build | Strong: a worktree per agent, Auto mode by default, model routing, techniques, permission rules, extensions, two agent CLIs, several accounts | Nothing that blocks a line |
| Automated checks | Review lists the checks the agent reports in `submit_for_review`. "Adversarial review" and "Quality gates must pass" are prompt text for the builder itself (`BUILTIN_TECHNIQUES` in `packages/store/src/settings.ts`). Once a PR exists: CI is watched and PR auto-fix sends failures and conflicts back, 3 tries ([screen-wall](screen-wall.md)) | Nothing is measured by oIDE before the PR. No reviewer independent of the builder. No acceptance criteria checked. No evidence kept |
| Review gate | Every agent waits in Ready for review for a person ([Review](screen-review.md)) | A verdict that lets a person skip low-risk work; paths that always need a person |
| Land | Open PR or Merge locally, each a click; nothing merges on its own | Auto-PR, opt-in auto-merge, an order for several ready branches |
| Feedback | [Usage](screen-usage.md): tokens, sessions, share merged and discarded | Flow numbers: lead time per card, first-pass yield, fix rounds, tokens per merged change |

## The competition on 2026-12-01

| Product | Starts work on its own | Checks the work before a person | Lands it |
| --- | --- | --- | --- |
| **OpenAI Symphony** (2026-04-27; a spec plus an Elixir reference, Codex and Linear only, "engineering preview") | Polls the Linear board every 30 s and dispatches while slots remain (default 10); restarts stalled runs; cards can block cards | Agents attach "proof of work: CI status, PR review feedback, complexity analysis, and walkthrough videos" | A Merging state: watches CI, rebases, resolves conflicts, retries flaky checks |
| **Factory Missions** (architecture post of 2026-04-10) | An orchestrator splits an approved plan into features and milestones | A validation contract ("a finite checklist of testable behavioral assertions") written before any feature; scrutiny and user-testing validators that "don't implement fixes"; a different model per role | Not described |
| **Cursor Automations** (2026-03-05; cloud) | Schedules, and events from Slack, Linear, GitHub, PagerDuty and webhooks | Bugbot reviews PRs; cloud agents with their own computers build, test and demo their work | Autofix CI |
| **Claude Code itself** | Cloud scheduled tasks (launched 2026-04-14 as Routines): schedule, API and GitHub-event triggers; a desktop app with a sidebar of parallel sessions; a `Workflow` tool for scripted multi-agent runs | `/code-review` levels up to a cloud multi-agent review; a Claude Approvals policy file (`.claude/approvals.yml`) for its GitHub App | Not checked |
| **Antigravity 2.0** (2026-05-19) | Cron-like scheduled tasks | Artifacts (task list, plan, diff) reviewed in Agent Manager | Not checked |
| **Conductor** (Mac; bought by Meta on 2026-11-04) | Routines (0.85.0: "on a schedule or via GitHub action", cloud, paid plans); workspaces from Linear and GitHub issues by hand | On a click: a Review button for an AI review of the changes (0.22.0) and failing CI checks forwarded to the agent (0.12.0); todos a person ticks block the workspace (0.28.4). Nothing described as running on its own | PR creation; no auto-merge found in its changelog |
| **Emdash** (open source, Apache-2.0, macOS, Windows, Linux; 9 agent CLIs named, SSH remotes) | No. Tickets from 10 trackers are sent to an agent by hand | Not described; CI checks are shown | Diff review, PR, merge |
| **Cline Kanban** (research preview) | Linked cards: "one task completes → commits → kicks off the next" | None: "skip review by enabling auto-commit / auto-PR"; relies on bypassing permissions | Auto-commit, auto-PR |
| **Aperant** (was Auto-Claude; AGPL-3.0; status disputed) | Not checked | A built-in planner, coder and QA loop that runs before the person reviews | Not checked |

Vibe Kanban is reported retired in 2026. Reports on Conductor's future after the acquisition conflict
(its changelog still shows releases up to 0.101.0 on 2026-11-25).

What the table says:

1. **Starting work from a queue is becoming standard** (Symphony, Cline Kanban, Cursor, Claude Code
   scheduled tasks, Conductor Routines). Without it oIDE is a workshop, not a factory.
2. **Verification is where the serious ones differ**, and all of them are cloud products or tied to
   one vendor. Among the local orchestrators none describes a gate that runs on its own: Emdash
   shows CI checks, Conductor reviews on a click and blocks on todos a person ticks, and Cline
   Kanban automates by skipping review.
3. **The independent field thinned** (Vibe Kanban, Conductor) while first-party apps took over "many
   sessions in one window". A nicer wall will not hold that ground. A line that checks one vendor's
   work with another vendor's model, on the user's machine and plan, is something a vendor's own app
   is unlikely to build.

## Why the gate comes first

- Osmani: "The fundamental constraint in a software factory isn't how much code we can churn out:
  it's how quickly we can verify it", and "you can only hand a loop as much autonomy as you can
  cheaply and reliably verify."
- Factory's own example Mission: validators raised 81 issues (65 blocking) in work the builders had
  handed off as correct, every milestone needed 2 to 4 validation rounds, and validation took 37% of
  the run time. A builder's "done" is not evidence, and checking is a real share of the cost.
- oIDE's `gates` and `review` techniques are the builder checking itself, and Review shows what it
  reports. That is the weakest kind of check for an unattended run.
- oIDE's edge: one supervisor already drives two vendors' CLIs ([antigravity](antigravity.md),
  ADR 0030), so the reviewer can be another model family than the builder, and main can run the
  project's checks itself instead of reading a report.
- A gate lowers the reading load; it proves nothing. Osmani keeps people on "a broken auth system,
  billing engine, or public API contract". The feature has to keep them there too.

## Sketch of the feature

Per project, opt-in, never for untrusted projects. Three stations, each on parts that exist.

1. **Gate** (`submit_for_review` → Verified). Main runs the project's check commands in the agent's
   worktree (declared in `.oide/`, trusted projects only, like the `setup` command in
   `.oide/config.json`) and records them as
   measured checks beside the reported ones. A reviewer agent (fresh context, read-only, the other
   CLI when both are set up) gets the card, its acceptance criteria and the diff and returns a
   verdict with findings. Findings become Review comments and go back to the builder through the
   existing feedback message. Bounded like PR auto-fix: 3 rounds, then over to the user. Useful
   without the rest: every manual agent gets it.
2. **Dispatch** (board → agents). A board column is the ready queue (Approved on the default board).
   Main starts an agent for the top card when its account has a free slot under Max running, by
   Priority, skipping cards blocked by an unfinished card. Reuses `goalForCard`, `AgentStarterService`
   and `link_agent`. Only a card a person moved into the column counts, so an agent or injected card
   text (SEC-26) cannot approve work.
3. **Landing** (Verified → PR → merged). Verified work opens its PR (`git.openPr`, the agent's PR
   draft); PR auto-fix already covers CI and conflicts. Merging stays a click by default; opt-in
   `gh pr merge --auto` leaves the decision to the forge's branch protection. A project list of
   paths that always wait for a person.

Build order: gate, dispatch, landing. Later sources for the same queue: GitHub Issues through the
user's `gh` ([ADR 0006](../../adr/0006-pull-requests-through-gh-from-main.md)), then Linear and Jira,
then schedules.

## Decisions it needs

- An ADR for unattended starts. It departs from the build brief (only the user starts agents) and
  narrows ADR 0027's prompt per start to "a person approved this card".
- An ADR for the reviewer: which CLI, which mode, the verdict tool on the
  [MCP server](mcp-server.md), how findings map to review comments. To check: whether the CLI's own
  `/code-review` runs over stream-json as `/compact` does ([cli-integration](cli-integration.md)).
- Check commands in `.oide/` and what an untrusted project may run (nothing).
- Hard rule 6 ([constraints](constraints.md)): reviewers count toward Max running; dispatch stops
  while an account is rate-limited; a plan-usage ceiling the user sets (meters from
  [ADR 0007](../../adr/0007-plan-usage-meters-from-rate-limit-events.md)); whether dispatch may go on
  after a reset time without a click (today oIDE never resumes by itself).
- Telemetry ([telemetry](telemetry.md)): dispatch, gate outcome, round bucket, landing; enums and
  buckets only.
- Security ([security](security.md)): cards and diffs are untrusted text for the reviewer; Bypass is
  never implied by Autopilot.

## Tickets (2026-12-01)

The sketch was split into 17 tickets on the kanban board "Software factory backlog (Autopilot)", a
local artifact of the maintainer's install (not in the repo), all in Proposed. Each ticket says what
to build, where, the rules that apply, acceptance criteria and tests. In build order:

| # | Ticket | Station | Blocked by |
| --- | --- | --- | --- |
| 1 | Measured checks: oIDE runs the project's check commands on an agent's work | Gate | |
| 2 | Reviewer agent: an independent read-only review with a verdict | Gate | |
| 3 | Verification gate: check, review, send back, until Verified | Gate | 1, 2 |
| 4 | Paths that always need a person | Gate | 3 |
| 5 | Acceptance criteria: from the card to the reviewer's verdict | Gate | 2 |
| 6 | Cross-vendor review: the other agent CLI reviews the work | Gate | 2 |
| 7 | Board cards: Blocked by, column roles and a person's approval | Dispatch | |
| 8 | Autopilot dispatch: the board starts agents for approved cards | Dispatch | 7 |
| 9 | Open the pull request on its own once work is Verified | Landing | 3 |
| 10 | Cards follow their agents to In review and Shipped | Dispatch | 7 |
| 11 | Opt-in auto-merge through the forge | Landing | 4, 9 |
| 12 | GitHub Issues as a source of cards (through the user's gh) | Sources | |
| 13 | Codex CLI as a third agent provider | Reach | |
| 14 | Flow numbers: lead time, first-pass yield, fix rounds, tokens per merged change | Insight | 3 for yield |
| 15 | Schedules: start a saved goal at set times | Sources | 8 |
| 16 | Evidence in the gate: screenshots of the running app | Gate | 2 for its last part |
| 17 | Answer agents from a phone (web mode) | Reach | |

What writing them settled (proposals until their ADRs are accepted):

- **What lets oIDE act on its own is local.** Autopilot on a board, opening a PR on its own,
  auto-merge and the gate's switches are settings of this install. They are never read from
  `board.json` or `.oide/`, so a pull or an agent's branch cannot turn them on.
- **A person's approval is local and tied to the content.** A card is approved when a person moved
  it into the queue column on this machine; the record holds a hash of its title, body and blockers,
  is used up by one start and is void when an agent changes the card. The project's check commands
  run only while their hash is the one a person accepted.
- **Check commands come from the project's main checkout**, never from the copy in the agent's
  worktree (the way the `setup` command is read today).
- **The reviewer works in its own throwaway worktree** made from the builder's branch, with write
  tools disallowed and every prompt denied. A CLI that cannot be made read-only (agy, ADR 0030)
  still cannot change the work.
- **A verdict is evidence, not proof.** Nothing merges on a verdict alone; work that touches a path
  that always needs a person never ends Verified; oIDE never merges a pull request itself (it may
  ask the forge to, opt-in per project). The one local exception, also opt-in per project, is the merge
  queue for repositories that land with Merge: it merges only work Verified again with main merged in
  ([verification](verification.md#local-landing-a-merge-queue-for-verified-work)).
- **Hard rule 6 is part of dispatch**, not an add-on: a free slot and nobody queued, no start while
  rate-limited, a plan-usage ceiling, a pace, a daily cap and a limit on work waiting for the person.

## Not the biggest gap

- **More agent CLIs** (Codex, Cursor, OpenCode): a reach gap against Emdash and Conductor, already
  planned over the ACP driver (ADR 0030).
- **Issue-tracker intake, schedules, triggers**: sources for the queue; little use before dispatch.
- **Cloud execution**: against the local, own-CLI design; [web mode](web-mode.md) on a server
  already keeps agents running with the laptop closed.
- **Phone approvals** (Conductor has an iOS remote): web mode in a phone browser covers part of it.
- **Evidence capture** (screenshots, recordings; Symphony, Cursor): a later gate input, through the
  Browser preview extension.
- **Flow metrics**: cheap once cards carry agents from start to merge.

## Sources (read 2026-12-01)

- Addy Osmani, "Software Factories, Light and Dark", 2026-07-20: https://addyosmani.com/blog/software-factories/
- Simon Willison on StrongDM's Software Factory, 2026-02-07: https://simonwillison.net/2026/Feb/7/software-factory/
- OpenAI, Symphony, 2026-04-27: https://openai.com/index/open-source-codex-orchestration-symphony/ and https://github.com/openai/symphony
- Factory, "How Missions Work", 2026-04-10: https://factory.com/news/missions-architecture and https://docs.factory.com/missions/overview
- Cursor Automations, 2026-03-05: https://cursor.com/blog/automations and https://cursor.com/docs/cloud-agent/automations
- Claude Code: the skill and tool list of the CLI this query ran on (`schedule`, `code-review`,
  `claude-approvals`, `Workflow`), and third-party coverage of Routines:
  https://winbuzzer.com/2026/04/16/anthropic-claude-code-routines-scheduled-ai-automation-xcxwbn/
- Antigravity 2.0 (third-party coverage): https://thenextweb.com/news/google-antigravity-2-desktop-cli-sdk-io-2026
- Conductor changelog: https://www.conductor.build/changelog ; the acquisition:
  https://techcrunch.com/2026/11/04/meta-acquires-ai-coding-startup-conductor/
- Emdash: https://github.com/generalaction/emdash
- Cline Kanban: https://github.com/cline/kanban and https://docs.cline.bot/kanban/features
- Aperant: https://github.com/AndyMik90/Aperant (search-level reading only)
- Vibe Kanban retired (third-party):
  https://dev.to/nora_podium/vibe-kanban-alternatives-in-2026-where-to-run-your-coding-agents-now-that-the-board-is-retired-3ki

Not read in full: Cursor, Antigravity, Aperant and Vibe Kanban are from search summaries of the
pages above. Devin, GitHub Agent HQ, Warp, Kiro, JetBrains Air and the Codex app were not checked.
