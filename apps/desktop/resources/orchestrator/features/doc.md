---
id: doc
title: Docs (Markdown specs, briefs and notes)
summary: A Markdown doc artifact with its own agent, for specs, briefs, PRDs, design rules and notes that people and agents read.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.create, artifacts.list, artifacts.get, artifacts.save, artifacts.startAgent, artifacts.writeDesignRules, artifacts.restore]
tools: [artifacts_create, artifacts_read, artifacts_write, artifacts_list, artifact_agent_start, agent_send, agent_read, oide_invoke]
stations: []
guide: [screens/artifacts.md]
---

# Docs (Markdown specs, briefs and notes)

## What it is
A doc is an artifact whose entry is a text file, usually Markdown, previewed rendered and edited in an editor beside
the preview. Every save is a new numbered version with History, Compare and Restore. It lives in the project's
repository (shared through git once committed) or in Personal (this computer only). It is best for writing that
other work reads: a spec, a brief for a design, a PRD, a project's design rules, meeting notes. Its artifact agent
writes and edits it for the person, and the person can point at a block in the preview and comment on it.

## When not to use it
- A question that needs study first (which option, what do others do): start research instead; it writes a research
  record, which is a doc with sources.
- Work to be built: cards on a board (plan with an agent) carry acceptance criteria and feed Autopilot; a doc does not.
- A layout or wireframe: a whiteboard or a design.
- A one-line fix to an existing doc: write it yourself with `artifacts_write` (an edit) instead of starting an agent.

## Needs and produces
Needs nothing to exist; a project is needed only for its agent (it runs under a project's settings) and for the
repository location. Produces a versioned Markdown file (front matter with title and kind is added when missing).
Several files are allowed, but one text file is the entry.

## Feeds and is fed by
A doc can be a design's brief (context for the design agent) and a design's rules (designs follow a doc chosen as
their rules). It can be context for plan with an agent or for a builder. Research hands over into a new doc (Spec,
PRD, ADR draft or Summary). "Write them from the project…" makes a "Design rules" doc from the project's code.

## Cost
A doc on its own costs nothing. Its agent takes no Max running slot but uses plan quota on every turn; one doc has
at most three live conversations at once. The design-rules writer is a doc agent with the same cost.

## How to drive it
- `artifacts.create` with kind doc: a new doc (title, project, repo or Personal, optional content).
- `artifacts.list`, `artifacts.get`: find a doc and read it with its versions.
- `artifacts.save`: a new version of the entry, as the person's own edit.
- `artifacts.restore`: bring back an earlier version as a new one.
- `artifacts.startAgent`: start a doc conversation with a first message (or `artifact_agent_start` from the
  orchestrator); then `agent_send` and `agent_read` to talk to it.
- `artifacts.writeDesignRules`: create the project's design-rules doc and start its agent (trusted projects only).
- `artifacts_create`, `artifacts_read`, `artifacts_write`: the orchestrator's own direct reads and small writes.
