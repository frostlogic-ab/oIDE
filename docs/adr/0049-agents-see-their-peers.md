# ADR 0049: Agents see their peers

- Status: accepted
- Date: 2026-12-08
- Departs from: the build brief's isolation of agents (each agent works alone in its own worktree and
  knows nothing of the others; only the person sees overlaps, in Source control). Builds on ADR 0027
  (agents starting agents: agents already read the agents they started) and ADR 0034 (reviewers).

## Context
Several agents often start together on one project and change the same files without knowing it; the
person finds out only when merging one makes the others conflict. Main already knows every live
worktree's changed files (`detectOverlaps` in `packages/git/src/overlaps.ts`, shown in Source control),
but the agents never see it. An agent that knows a sibling is rewriting `git.ts` can keep clear of it,
or keep its own edits there small.

## Decision
- One read-only MCP tool, `peers` (`mcp__oide__peers`), offered only to an ordinary agent in its own
  worktree of a project (not a reviewer, a board planner, an artifact or retrieval agent, nor an agent in
  the project folder). Input `{ note? }`: one line, at most 200 characters, on what the caller is changing.
- It lists the other live branch agents of the **same project** (worktree exists, not archived; not
  reviewers, planners or artifact agents): agent id, title, linked card title, status, note, and changed
  file paths against each one's base, uncommitted edits included (`changedFiles`, at most 40 per peer, then
  "+N more"). Files the caller changes too are marked and listed first (case-folded like
  `intersectChangedFiles`). The answer is plain text under 3 KB.
- What crosses between agents: titles, card titles, statuses, notes and changed **file paths**. Nothing
  crosses projects; no diff contents, commit messages or transcripts are shared.
- Notes live in the MCP server's memory, per agent, and go with the agent when it is archived or removed.
- Cheap on purpose: one `git diff --name-only` plus the untracked listing per worktree per call; no
  `git merge-tree` conflict prediction (Source control keeps that).
- The contract of worktree agents (Claude Code, Codex, Antigravity) gets two short lines: call `peers` with
  a note once the files are known and again right before `submit_for_review`; where a peer changes the same
  files, keep edits small and local, do not reformat or move code, and mention the overlap in the summary.
  The tool is pre-allowed (no permission prompt).

## Consequences
- Agents of one project can read each other's titles, card titles, notes and file paths. A project's
  agents already share its repository, so this reveals nothing they could not read from git; another
  project's agents are never listed.
- The person sees no new page; fewer merges conflict. The note is what an agent chose to write: it is shown
  as the agent's text, cut to one line, and never sent to telemetry (`peers_read` holds counts only).
- Every call costs one diff per live worktree of the project; with many agents that is a few git processes
  per call, twice per task.
- Base for later collaboration cards (agents messaging each other, an overlap heads-up from oIDE).
