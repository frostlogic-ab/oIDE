## [2026-12-02] build | Codex status-bar meter, one-row Spawn footer, Move to queue on cards

Three issues the user noticed:

- **Codex plan meter.** The status bar showed Codex usage only as "· 6% used" text on the Codex chip. The
  Usage group now has a Codex meter beside Claude Code's: a bar for the window Codex reported (`CliInfo.usage`)
  that is closest to its limit, with the plan type and every window's reset in its tooltip. Main drops the
  windows on sign-out and when the plan changes, so another account's or plan's numbers never show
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
