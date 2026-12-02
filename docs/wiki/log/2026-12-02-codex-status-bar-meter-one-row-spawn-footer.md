## [2026-12-02] build | Codex status-bar meter, one-row Spawn footer, Move to queue on cards

Three issues the user noticed:

- **Codex plan meter.** The status bar showed Codex usage only as "· 6% used" text on the Codex chip. The
  Usage group now has a Codex meter beside Claude Code's: one bar per usage window Codex reported
  (`CliInfo.usage`), with the plan type and resets in its tooltip
  ([desktop-shell](../pages/desktop-shell.md), [codex](../pages/codex.md)).
- **Spawn footer.** With Codex picked, the longer "Runs `codex app-server` in its own worktree" note wrapped Spawn
  agent onto a second line. The note now truncates (full text on hover) and reads "in a worktree"
  ([screen-spawn](../pages/screen-spawn.md)).
- **Approve outside the queue.** A backlog card showed an `aria-disabled` Approve, and only its tooltip said why.
  It now offers **Move to <Queue>**, the user move that approves the card ([kanban-boards](../pages/kanban-boards.md)).

Also asked: why Codex and Antigravity have no model presets. Claude Code's presets are model *strategies* (one
model, or subagent tasks routed to different models through Claude Code's subagents, with effort); neither
agy over ACP nor Codex's app-server lets oIDE choose a model per subagent, so ADR 0030 and ADR 0040 left them out.
Codex does list reasoning efforts per model (`model/list`), which is a possible follow-up (today only through
`-c model_reasoning_effort=…` in Extra CLI flags).
