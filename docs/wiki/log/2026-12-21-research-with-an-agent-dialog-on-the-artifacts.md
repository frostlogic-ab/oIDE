## [2026-12-21] build | Research with an agent… dialog on the Artifacts screen, boards and the Command bar

A person starts a research from a question, what they know and where to look, and sees what the agent reaches and
that it writes a record, not cards. `Research/ResearchDialog.tsx` (built like Plan with an agent…) calls
`artifacts.startResearch` and opens the record on its research conversation. Entry points: **Research…** in the
Artifacts screen's header (in the current folder), a board's header and its Agent panel intro (the board as `from`),
and the Command bar. The dev mock starts a record and a research conversation; `packages/ui` gains a `research` icon.
Pages: [research](../pages/research.md#the-dialog-research-with-an-agent),
[screen-artifacts](../pages/screen-artifacts.md), [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent).
No new telemetry: main's `research_started` already carries the `source`.
