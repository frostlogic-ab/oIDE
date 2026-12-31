## [2026-12-31] decision | Web pages are read by research subagents without a shell or the Vault

A web page can hold orders for an agent, and since today a research agent may use the Vault and SSH. Its subagents, which read the pages, had all its tools.

- `web-researcher` and `fact-checker` have a fixed `tools` list in `--agents` ([research](../pages/research.md#who-reads-web-pages)). Recorded on CLI 2.1.358: neither sees Bash
  or a Vault tool, so such a list also keeps MCP tools out ([cli-integration](../pages/cli-integration.md#the-tools-of-the-research-subagents)).
- Main refuses the Vault's tools to every subagent of a research agent, and `web_capture` to the research agent itself (`ToolUseOrigins.originOf`;
  [ADR 0062](../../adr/0062-research-agents-open-public-web-pages-in-a.md), amendment 2026-12-31).
- `test/security/vault.test.ts` has a planted page. The limits are in [security](../pages/security.md#web-pages-in-a-research) and as L12 in the [review](../pages/vault-security-review.md).

The recorder no longer replaces the user name when it is `oide`: it renamed the `mcp__oide__` tools in the recording.
