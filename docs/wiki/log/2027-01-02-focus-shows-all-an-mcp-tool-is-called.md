## [2027-01-02] build | Focus shows all an MCP tool is called with

The permission prompt in [Focus](../pages/screen-focus.md), an artifact's Agent panel and the orchestrator's panel showed only "Use create_pr (github)" for an MCP
tool, not what is sent. It now shows the whole input as JSON, under Claude Code's and Antigravity's tool names. `lib/wholeInput.ts` makes that text for the prompt and for
the [answer cards](../pages/screen-wall.md#what-clears-the-most), which showed it already. With an empty input the summary stays. No telemetry change: the answers are counted as before.
