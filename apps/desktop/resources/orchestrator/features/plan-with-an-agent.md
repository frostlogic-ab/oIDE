---
id: plan-with-an-agent
title: Plan with an agent (cards from a goal)
summary: A read-only planning agent turns a goal into well-formed proposed cards on a board, each with acceptance criteria, priority, effort and blockers.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.planBoard, artifacts.list, artifacts.create]
tools: [board_read, agent_send, agent_read, oide_invoke]
stations: [cards]
guide: [screens/artifacts.md]
---

# Plan with an agent (cards from a goal)

## What it is
"Plan with an agent…" on a board takes a goal ("add SSO") and starts a planning agent on that board. It reads the
board and the project read-only (it may hand reading to subagents on a large project), splits the goal into cards one
agent can finish and verify in one sitting, and adds each to the plan column (the first column without a role,
Proposed on a new board) with Why, What to build and a testable Acceptance criteria list, the board's Priority and
Effort, and real blockers. It never moves a card, never touches the queue, never starts agents or changes files. The
person then reads, edits and approves the cards they want by moving them into the queue. This is the best input for
Autopilot: the reviewer judges against the criteria and Autopilot orders by priority and blockers.

## When not to use it
- One small, clear task: a single card, or just start a builder.
- Small changes to the board itself (rename, sort, close cards): the board's chat.
- The question is still open: research first, then plan its cards.
- Building from a design: use plan the build, which fills the goal and tracks what changed in the design.

## Needs and produces
Needs a board with a project and a plan column (a board where every column is the queue or done cannot plan; one
with no project gets `needs_project`). Context: up to ten artifacts or project files (no links; it does not browse)
and screenshots. Produces proposed cards created by the planner; once the person moves one out of the plan column it
is theirs. The planning conversation stays a tab in the board's Agent panel until ended.

## Feeds and is fed by
Fed by a goal, research records (their hand-over to cards), designs (plan the build) and docs as context. Feeds
the board, its proposed-card triage, the person's approval and then Autopilot. Its cards carry the acceptance
criteria that the Cards readiness station looks for once they are in the queue.

## Cost
Claude Code only, mode capped at Auto, never Bypass. No Max running slot, but it is one of the board's at most three
live conversations, and a big goal costs plan quota (more with subagents). The Model row lets the person pick a
stronger model for a large feature or a cheaper one for a small change.

## How to drive it
- `artifacts.list` with kind board and the project: find the board (most recently changed first).
- `artifacts.create` with kind board in the repository: make one when the project has none.
- `artifacts.planBoard` (board id, goal, context, optional attachments, projectId, mode, model): start the
  planner; answers its agent.
- `agent_read` on it: progress and its closing list of cards; `agent_send` to refine the plan.
- `board_read`: read the new cards to the person before they approve any.
