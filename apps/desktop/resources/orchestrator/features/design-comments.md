---
id: design-comments
title: Design comments (point and comment)
summary: Numbered comment pins on elements of a design or blocks of a doc, collected and sent to its agent as one message.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.pins, artifacts.setPins, artifacts.startAgent]
tools: [agent_send, agent_read, artifact_agent_start, oide_invoke]
stations: []
guide: [screens/artifacts.md]
---

# Design comments (point and comment)

## What it is
In a design's or doc's Preview, the Comment tool (key C) turns on the element picker: the person clicks an element
and writes what should change there. Each comment becomes a numbered pin: on a design a marker drawn on the element (it follows the page at
every size, and records the width when made at a fixed size); on a doc an outline on the picked block. The pins
collect in the Agent panel's Feedback tray, where the person ticks some and presses "Send N to agent", which sends
them with any typed text as one message (starting a conversation when there is none). Sent pins remember the version
and agent; once that agent saves a newer version each asks "Addressed in vN?" with Compare, Resolve and Reopen.
Design check findings can be added to the tray as pins too.

## When not to use it
- A change that is not about one element (a new page, a different direction): just tell the agent with `agent_send`.
- Whiteboards and boards: no comment tool; describe the change in words.
- A React design whose live preview is not served, or a preview showing unsaved edits: commenting is off until the
  design is saved.
- More than 100 pins on one artifact: resolve old ones first (main refuses past the cap).

## Needs and produces
Needs a design or doc with a saved version and its live preview. Pins point at the saved version's elements by
selector; a pin whose element is gone shows "Element not found on this version" with Re-pin. Pins are kept in
oIDE's own database, never in the artifact's folder or git, and are deleted with the artifact. Produces a message to
the artifact's agent and, from it, new versions.

## Feeds and is fed by
Fed by a design or doc and its preview. Feeds the artifact agents (the comments are a message to the selected
conversation). Variations keep their pins: using a variation moves its pins to the entry.

## Cost
Pins cost nothing. Sending them is one agent turn: plan quota, no Max running slot.

## How to drive it
- `artifacts.pins`: read an artifact's pins (number, where, quoted text, comment, sent and resolved state).
- `artifacts.setPins`: replace the whole pin list; read first and write the full list back, since it overwrites.
  Each change shows in the orchestrator's transcript as a design comment.
- `agent_send`: the simplest way to pass the same feedback in words to a live design or doc conversation;
  `artifacts.startAgent` or `artifact_agent_start` when none is live.
- `agent_read`: check what the agent did with the comments.
