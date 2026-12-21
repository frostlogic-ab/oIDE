## [2026-12-21] build | Research records in the Artifacts screen: badge, filter, question, strip, Agent panel intro

A research record is stored as a doc, so it used to disappear among the docs. The grid's kind filter now has a
**Research** tab (Docs leaves the records out; `isResearch`, `kindTabOf` in `model.ts`), and each record's card a
Research badge. The details pane shows the question (cut at 300 characters) and "Started from <title>" while that
artifact exists. The open view reads "Research record · v<n>" and an `ArtifactHeaderStrip` says "Researching…" while a
conversation is on a turn, or "The research agent has a question for you" with Answer (Agent panel on that
conversation). The Agent panel on a record has its own intro and placeholder, and offers Claude Code only and no
Bypass, as main already enforces. No new telemetry event: `research_started` and `research_handoff` already answer
whether research is used and handed over.
Pages: [screen-artifacts](../pages/screen-artifacts.md#research-records), [research](../pages/research.md#the-record).
