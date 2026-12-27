---
id: verification-gate
title: The verification gate
summary: When an agent submits, oIDE runs the project's accepted checks and an optional independent reviewer, sends failures back to the agent, and marks passing work Verified.
areas: [checks, verification]
screens: [review, settings]
commands: [checks.forProject, checks.accept, checks.save, settings.saveProjectSetup, checks.run, checks.cancel, checks.output, checks.changed, verification.changed, verification.rerunLine, review.requestReview, review.reviewerState]
tools: [oide_invoke, agent_read, ui_open]
stations: [checks, gate]
guide: [worktrees-and-review.md]
---

# The verification gate

## What it is
When an agent in its own worktree submits for review, oIDE can check the work before telling the person it is ready (Settings › Agents › Verify work before review). It runs the project's declared checks (typecheck, lint, tests, build) in the worktree. A failure goes back to the agent as a message marked "Sent by oIDE", telling it to fix the cause and never weaken a test; the agent submits again. If the checks pass and the independent reviewer is on, a read-only second agent gives a pass or fail verdict; a fail goes back as feedback. When every step that ran passed, the tile says Verified. It is what makes unattended work safe enough to land, and the core of Autopilot's line.

## When not to use it
- The project has no declared checks and the reviewer is off: nothing is measured, so the work is just Ready for review.
- Agents in the project folder, artifact agents, reviewers and untrusted projects are never gated.
- Verified is evidence, not proof: the person still reads the diff unless the project lands on its own.

## Needs and produces
Needs a trusted project with checks declared in .oide/checks.json (or built in Settings › Projects › Checks) and accepted by the person on this computer; a changed list must be accepted again. Produces a result per check with its output, a reviewer verdict with findings, and the agent's state: Verified, or Gate failed after at most 3 send-backs in a row (1 to 5 in Settings), handed over to the person.

## Feeds and is fed by
Fed by an agent's submit for review. Feeds the Review screen (Checks oIDE ran, Verification), the Wall tile, and landing: only Verified work lands on its own. The person can step in at any time; a message, Stop, Pause, Send feedback or Ask to resolve cancels the running step.

## Cost
Checks run on this computer, at most two runs at once. Each send-back is a normal message that waits for a Max running slot (default 3, one limit for the whole computer) and spends plan quota. The reviewer is off by default because it is another agent: its own slot and plan quota. If the agent hits its plan limit, the gate stops and sends nothing.

## How to drive it
- `checks.forProject`: the declared checks; accepted here or not.
- `checks.accept`: accept the shown list; waits for the person's confirmation, in oIDE's own dialog with every command. Never accept commands they have not seen. When you show it, the window opens the project's Checks block first. Turning on Merge into main asks this question by itself when the checks are not accepted: do not also call `checks.accept`, unless the answer's `say` tells that nothing lands yet and the person wants to accept them now.
- `checks.save`: write the project's checks list and accept it; confirmed by the person.
- `settings.saveProjectSetup`: set the command that prepares each new worktree (for example npm install), or clear it with null; confirmed by the person. `checks.forProject` shows the current one under `setup`.
- `checks.run` and `checks.cancel`: run the checks now on an agent's worktree (confirmed), or cancel.
- `checks.output`: the end of one check's output.
- `checks.changed` and `verification.changed`: did the worktree change since the last run or since Verified.
- `verification.rerunLine`: when several agents failed the same tests and oIDE held their work, run the checks of all of them again, by the alarm's id (confirmed). Agents it could not start come back with the reason.
- `review.reviewerState` and `review.requestReview`: whether a reviewer can start, and start one.
- `ui_open` to Settings › Agents: the gate and reviewer switches.
