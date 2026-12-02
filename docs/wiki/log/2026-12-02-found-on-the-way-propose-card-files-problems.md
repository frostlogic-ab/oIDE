## [2026-12-02] build | Found on the way: propose_card files problems builders did not cause as Proposed cards

Builders kept finding problems outside their card (the m2-soak heap flake also red on main, the macOS
runner not acquired, git-heavy suites at 149–176 s, the Antigravity replay log race) and either fixed them
in the wrong pull request or wrote them only into a review summary, where a person had to find them.

- New MCP tool `propose_card { title, why, evidence, priority? }`, listed only for an agent linked to a
  board card, pre-allowed in every CLI so an unattended Autopilot builder is never held at a prompt.
  Main picks the board, source card and column (first column without a role: Proposed; never the queue),
  adds one card by the agent linked to its own card (new optional `BoardCard.foundOn`), and turns a title
  close to a proposed card's title into a comment on that card; a close card already approved or in work
  gets nothing (a security review pointed out that card goals and running agents read those comments).
  Priority P2 or P3 at most; 10 per agent.
  Reviewers stay read-only (ADR 0034).
- `goalForCard` ends with `FOUND_ON_THE_WAY_LINE` (Autopilot's goal too).
- Card panel: a *Found on the way* section links both ends; `board_read` shows them.
- Telemetry: `card_proposed { by, outcome }`.

Pages: [kanban-boards](../pages/kanban-boards.md#found-on-the-way), [autopilot](../pages/autopilot.md),
[mcp-server](../pages/mcp-server.md), [telemetry](../pages/telemetry.md).
