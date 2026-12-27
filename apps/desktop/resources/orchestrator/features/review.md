---
id: review
title: The Review screen
summary: Read an agent's diff file by file, comment on lines, send the comments back as feedback, see checks, evidence screenshots and an optional reviewer's verdict.
areas: [review]
screens: [review]
commands: [git.diff, review.comments, review.addComment, review.updateComment, review.deleteComment, review.sendFeedback, review.setViewed, review.viewed, review.evidence, review.card, review.designs, review.designShot, review.requestReview, review.reviewerState]
tools: [oide_invoke, agent_read, agent_send, ui_open]
stations: []
guide: [screens/review.md, worktrees-and-review.md]
---

# The Review screen

## What it is
Review shows one agent's changes against its base: changed files with totals on the left, the diff in the middle (unified or split, Viewed per file), and a summary column on the right with the card the work came from (a link, and its acceptance criteria), the agent's own summary and the checks it says it ran, the checks oIDE ran, the verification steps, evidence screenshots with captions, the person's feedback list, and the finish actions (Open pull request and Merge into main; the main button is the one that matches how the project lands work). The person clicks a line to comment; comments collect until Send feedback to agent sends them as one message, and the agent revises and submits again.

Request a review starts an independent, read-only reviewer agent on the branch; its verdict (pass or fail, findings by severity) appears here. It never merges or approves anything. For a card that links designs, Compare with design renders the linked design next to the change.

Use it when the person wants to read and judge an agent's work before it lands, or to steer a revision precisely.

## When not to use it
- To ask one general question or give one instruction, a message (`agent_send`) is simpler than line comments.
- To watch an agent while it still works: Focus.
- When the project lands Verified work on its own, Review is optional reading, not a required step.

## Needs and produces
Needs an agent with changes, usually Ready for review. Produces review comments, a feedback message to the agent, a reviewer verdict, and from the finish actions a pull request or a local merge (see landing). Evidence screenshots are taken by the agent with its capture tool from a local dev server, and stay on this computer.

## Feeds and is fed by
Fed by an agent's submit for review and by the verification gate's results. Feeds the agent (feedback starts its next round) and landing.

## Cost
Reading is free. Send feedback wakes the agent: a Max running slot (default 3, one limit for the whole computer) and plan quota. A reviewer agent is a full agent: its own slot and plan quota.

## How to drive it
- `git.diff`: the agent's changes, file by file.
- `review.comments`, `review.addComment`, `review.updateComment` (reword one not sent yet), `review.deleteComment`: read and write line comments.
- `review.sendFeedback`: send the comments (and an optional note) as the agent's next message.
- `review.viewed` and `review.setViewed`: which files were marked as viewed.
- `review.evidence`: one screenshot from the agent's evidence.
- `review.card`: the board card the work came from: its title and acceptance criteria.
- `review.designs` and `review.designShot`: the designs linked on its card, rendered for comparison.
- `review.reviewerState` and `review.requestReview`: whether a reviewer can start, and start one.
- `agent_read`: the agent's review summary.
- `ui_open` with the agent id: open it in Focus, whose Changes tab links to Review.
