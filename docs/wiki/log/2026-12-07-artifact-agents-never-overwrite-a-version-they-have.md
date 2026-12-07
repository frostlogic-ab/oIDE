## [2026-12-07] build | Artifact agents never overwrite a version they have not read

An agent's whole `artifacts_write` (`content` or `files`) used to replace the artifact even when the
person in the open view (or, once an artifact has several conversations, another agent) had saved a
newer version since the agent read it. The MCP server now remembers, per agent and artifact, the last
version the agent saw (a read, or its own whole write or create) and passes it as `baseVersion`; main
gives it to the store as `seenVersion`, which refuses with `conflict` under the per-artifact lock when a
later version was written by anyone but that agent. The agent is told "<title> changed since you read it
(v12, by the user). Read it again with artifacts_read, then write." and nothing is written. Its own
versions do not count, `edits` alone are not checked (they fail on their own when their text is gone),
and `board_update` is unchanged. The renderer mock's artifact agent behaves the same.

Pages: [mcp-server.md](../pages/mcp-server.md) (`artifacts_write`), [artifacts.md](../pages/artifacts.md)
(Store API, MCP tools and agents).
