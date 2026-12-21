---
id: research
title: Research records
summary: A research agent studies a question in the project's code and on the web and writes a cited research record, handed over to cards, a design or a doc only when asked.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.startResearch, artifacts.startAgent, artifacts.planBoard, artifacts.create]
tools: [agent_send, agent_read, artifacts_read, prompts_list, prompt_answer, oide_invoke]
stations: []
guide: []
---

# Research records

## What it is
When the person wants something but lacks the full picture (should we, which option, what do others do), a research
agent studies the question first: the project's code read-only, the web through the person's own CLI, and subagents
in parallel (code researcher, web researcher, fact checker). It may ask up to four questions before the deep pass.
It writes a research record: a doc with Summary, Findings, Options, Recommendation, Impact on the project, Risks,
Open questions and Next steps, every claim citing a numbered source. Depth is thorough (several threads, key claims
checked) or quick (one or two threads, no checking pass). It never writes cards, other artifacts or code.

## When not to use it
- The person already knows what to build: plan with an agent straight away, or a builder for one task.
- A question about this codebase alone that one agent can answer quickly: ask a builder or an artifact agent.
- Writing a spec from known facts: a doc.

## Needs and produces
Needs an open project and a question (up to 8000 characters); optional context of artifacts, project files and links
(up to ten) and screenshots. Produces a research record (Personal by default, or the repository), with a Research
badge and its own tab in the library. Follow-ups and new questions go to the record's Agent panel, and every
conversation there is a research agent.

## Feeds and is fed by
Can start from a board (the record files beside it). Feeds three hand-overs, each with the record as context: cards
(a board's planning agent, see plan with an agent), a new design, or a new doc (Spec, PRD, ADR draft or Summary). The
person starts a hand-over from the record's buttons, or says it in the research chat; the agent then asks oIDE, and
oIDE asks the person to allow it.

## Cost
Claude Code only, never Bypass, mode capped at Auto. It takes no Max running slot but is one of the record's (at most
three) live conversations, and a thorough research with parallel subagents uses a lot of plan quota. In Manual or
Plan mode it asks before every search and page. Rate limits stop it; it is never retried in a loop.

## How to drive it
- `artifacts.startResearch` (projectId, question, optional title, location, folderId, from, context, depth, mode,
  model; source names where it started): creates the record and starts its agent.
- `agent_send` to the research agent: a follow-up, or ask for the hand-over ("create the cards");
  `agent_read` and `artifacts_read` to report what it found.
- `prompts_list`, `prompt_answer`: its pending questions (with the person's answers) and the hand-over prompt,
  which the person decides.
- `artifacts.startAgent` on the record: a new research conversation.
- Hand-over without the agent: `artifacts.planBoard` with the record as context for cards; `artifacts.create`
  (from research) then `artifacts.startAgent` with the record as context for a design or doc.
