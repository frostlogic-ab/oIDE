---
id: plan-the-build
title: Plan the build (cards from a design)
summary: Turns a design into board cards that link it, and on a later run plans only what changed in the design since it was last planned.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.planBoard, artifacts.designChanges, artifacts.designPlanned, artifacts.designCards, artifacts.get, artifacts.list, artifacts.create]
tools: [board_read, agent_read, agent_send, oide_invoke]
stations: [cards]
guide: [screens/artifacts.md]
---

# Plan the build (cards from a design)

## What it is
"Plan the build…" on a design opens plan with an agent on a board of the design's project, with the design as context
and the goal "Build the design <title> in this project: split it into cards a builder can finish, each linking the
design." The planner links the design on every card that builds part of it, so each builder gets the design itself
as context, and the design's "On cards" lists those cards. When the design changes later, "Changes since" picks the
version to plan from (by default the version of its last plan, else the version current when this board's newest
linking card was made, else the whole design), and the planner gets the list of what changed and must map every
change to a card, or name it as already done in the code. When the design is already on cards, the default is to
plan only what those cards don't cover.

## When not to use it
- A goal with no design: plan with an agent.
- The design is still moving: finish it with its agent first; every re-plan costs a planning run.
- A small visual tweak to code already built: a single card or a builder may be enough; plan the build still covers
  small changes but the planning run is the cost.

## Needs and produces
Needs a saved design with files, a project and a board in that project (with no board, create one; with no project
there is no code to build it in). The planner reads the saved version, so unsaved edits must be saved first.
Produces proposed cards that link the design, and a record of the version planned, used as the next default.

## Feeds and is fed by
Fed by a design (and its comments and versions). Feeds a board's proposed cards, their approval, and Autopilot;
builders of those cards get the design as context and build to match it.

## Cost
Same as plan with an agent: Claude Code only, capped at Auto, no Max running slot, one of the board's at most three
live conversations, plan quota per run. A change list too long for the message goes to a file in the planner's
folder.

## How to drive it
- `artifacts.designCards`: which cards already link the design, and how many are done.
- `artifacts.designPlanned`: the version, board and time of its last plan (null if never).
- `artifacts.get`: the design's kept versions; `artifacts.designChanges` (from, to): what changed, with counts.
- `artifacts.list` with kind board, or `artifacts.create` with kind board: the board to plan on.
- `artifacts.planBoard` with the design in context, the build goal, `designSince` (design id and version) for a
  re-plan, and `covered` (missing or all) when it is already on cards.
- `agent_read`, `agent_send` and `board_read`: follow the planner and read its cards to the person.
