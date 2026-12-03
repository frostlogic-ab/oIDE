## [2026-12-02] decision | Reviewers can propose problems they find on the way

A reviewer that spotted a problem outside the change it reviews (a test that was already flaky, a bug next to the
diff) could only write it into its verdict summary. ADR 0034 gains an amendment: a reviewer may call `propose_card`
against the card of the builder it reviews. That is a board write (one Proposed card, `foundOn` the builder's card,
or a comment on a proposal with a close title), never a write to the repo, a file, an artifact or another card's
content.

Main's `proposalCardOf` resolves the reviewer's `spec.reviewOf` to the builder's card and reports `by: 'reviewer'`
(`card_proposed`); the body reads "Found on the way while reviewing the work on …". oIDE's MCP server lists the tool to
a reviewer only when that card exists and adds it to the reviewer's callable set; every other writing tool is still
refused. The reviewer allow lists gain it (`REVIEWER_OIDE_TOOLS`, `AGY_REVIEWER_ALLOW`, `CODEX_REVIEWER_ALLOW`), and
`reviewerContract` gains one line (the Codex recorder's `REVIEW_CONTRACT` mirrors it).

Pages: [kanban-boards](../pages/kanban-boards.md), [mcp-server](../pages/mcp-server.md),
[agent-supervisor](../pages/agent-supervisor.md), [verification](../pages/verification.md),
[security](../pages/security.md).
