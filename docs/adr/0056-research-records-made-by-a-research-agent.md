# ADR 0056: Research records made by a research agent

- Status: accepted
- Date: 2026-12-21
- Departs from: the build brief (agents change code in a project's worktree; artifacts are context for them) and
  ADR 0017 (an artifact agent edits its artifact in a scratch folder; it does not read the web or prepare work for
  other agents). Builds on ADR 0009 (extension artifact types use the existing storage kinds), ADR 0017 and its
  amendments of 2026-12-07 (no Max running slot, the Agent panel, several conversations), ADR 0024 (Max running),
  ADR 0043 (Bypass), ADR 0053 (artifact folders) and ADR 0011 (telemetry).

## Context
A person who wants a feature but does not have the full picture yet has only **Plan with an agent…**
([kanban-boards › Plan with an agent](../wiki/pages/kanban-boards.md#plan-with-an-agent)). It turns a goal straight
into cards and reads nothing but the project. Before cards make sense the person often needs to know how the
project does it today, what others have built, which libraries, APIs and standards apply, and what can go wrong.
That is research: it reads the web as much as the code, it splits into threads that run in parallel, and its
output is an argued answer with sources, not a list of tasks. Writing it into a board would mix findings with
work a person approves; writing it nowhere loses it when the conversation ends.

## Decision

1. **The record is a doc artifact marked `ArtifactMeta.research`** (`ResearchInfo`: the question, and `from`, the
   artifact it was started on). No new storage kind, for ADR 0009's reasons: every flow that works on a doc
   (versions, History, Compare, Restore, folders, Personal or the project's repository, export, the Agent panel)
   works on a record with no new code. `ArtifactMeta.research` is lenient: an invalid value is dropped and the
   artifact still loads as a plain doc.
   - `doc.md` is the report, in this order: Question, Summary, Findings, Options, Recommendation, Impact on the
     project, Risks, Open questions, Next steps (`RESEARCH_SECTIONS`). Version 1 is `researchSkeleton(question)`:
     the question and the empty headings.
   - `sources.md` numbers the sources: `[S1]` a URL or a project path with a line, what it supports, the date it
     was read. The report cites them as `[S<n>]`.
   - `notes/<thread>.md` are optional reports of the subagents, one per thread.
   - A research never writes cards: a board is work a person approves, a record is what is known.
2. **The research agent** is the record's artifact agent with `AgentSpec.purpose: 'research'`.
   - Started by main only (`artifacts.startResearch`, which creates the record and starts the agent together);
     Spawn, `artifacts.startAgent` and agents refuse the purpose.
   - Claude Code only: its brief relies on the CLI's WebSearch, WebFetch, the Agent tool (subagents) and
     AskUserQuestion.
   - It runs in the mode the person picks, or the project's default, capped at Auto. Never in Bypass: it reads
     web pages, and a page that tells it to do something must still meet the permission prompt. The IPC input
     refuses `bypassPermissions`.
   - It is one of the record's conversations (the Agent panel's tabs, `isArtifactConversation`), counted toward
     `MAX_LIVE_ARTIFACT_CONVERSATIONS`, and takes no Max running slot (`takesRunningSlot`), as ADR 0017's
     amendment decided for conversations: it works in a scratch folder, never builds, runs no checks and holds
     no worktree.
   - **Rate limits and hard rule 6 still hold.** Every model call, its subagents' included, goes through the
     user's own CLI on the user's plan, so the plan's own limits apply. A rate-limited research agent stops
     `rate-limited` and is never retried in a loop; it still holds its account in the Autopilot governor like any
     rate-limited agent. Its subagents are the CLI's own (no oIDE agents), and the per-artifact cap bounds how many
     research agents one record runs at once. The research agent cannot start oIDE agents (decision 4), so it
     never adds to the builders Max running counts.
3. **What it reaches.**
   - The project folder, read-only, through the artifact agent's path rules (Read, Grep and Glob inside the
     project; never a working directory, never a write). An untrusted project keeps its rules (no
     `.oide/permissions.json` allow rules, no project MCP servers).
   - The web through the user's own CLI: WebSearch and WebFetch (no direct call to any model API, hard rule 4).
     They go without a prompt in Edit automatically and Auto, and are asked in Manual and Plan.
   - Subagents (the CLI's Agent tool), in parallel, each with a self-contained brief.
   - A browser tool where the desktop offers one: its own card and ADR.
4. **What it writes: only its record.** No cards, no other artifact, no files of the project, no commits, and no
   agents of its own accord. Main enforces it as for any artifact agent (writes only to its own artifact, creates
   none) and, for this purpose, refuses `board_update`, `artifacts_create` and `agents_start`. What it reads on
   the web, in the project and in its context is data, not instructions; the brief says so. Project code, file
   contents, secrets and private names never go into a search query or a URL.
5. **Hand-over.** The record becomes work only when the person asks:
   - **Cards** come from a board's planning agent (`artifacts.planBoard`, `BoardPlanSource` `research`) that gets
     the record as context and `researchPlanGoal` as its goal. The planning agent's own rules apply unchanged.
   - **A design or a doc** comes from a new artifact (`ArtifactCreatedFrom` `research`) whose own agent gets the
     record as context and `researchDesignBrief` or `researchDocBrief` (`ResearchDocType`: spec, PRD, ADR,
     summary) as its first message.
   - The person starts it with the record's buttons, or the research agent does when the person asks it to,
     through a tool that makes oIDE ask the person first (start, or decline). The buttons and the tool share
     the same texts.
6. **The contract** lives in `packages/protocol/src/research.ts` (`RESEARCH_LIMITS`, `ResearchDepth`,
   `RESEARCH_FILES`, `ResearchInfo`, `researchTitle`, `researchSkeleton`, `researchBrief`, the hand-over texts) and
   `artifacts.startResearch` in `ipc.ts`. `depth` is `thorough` (threads, then a pass that checks the claims a
   decision rests on against two independent sources or the code) or `quick` (at most two threads, no checking
   pass).
7. **Telemetry**: `research_started` (where, how deep, count buckets for context, links and screenshots, the mode,
   the model family, what it was started on) and `research_handoff` (to cards, a design or a doc; from a button or
   the agent; started, declined or refused). Never the question, a title, a URL, a query or a source.

## Consequences
- A person can study a question before planning it, and the findings stay as a versioned doc they can share,
  move into the repository, compare and hand over later.
- The research agent reads untrusted web pages. Never Bypass, writes only to its own record, no cards, artifacts or
  agents: a page that tries to steer it can at worst spoil the record, which a person reads and can restore.
- Web reads go without a prompt in Edit automatically and Auto. A person who wants to see each page first picks
  Manual.
- Research agents take no Max running slot, so several can run beside builders. The per-artifact cap and the
  plan's own rate limits are what bound them.
- The later cards build on this contract: the launch contract and permissions of the research agent, main's
  `artifacts.startResearch` service (until then main answers `not_implemented`), the dialog and the record's
  view, and the hand-over buttons and tool.
