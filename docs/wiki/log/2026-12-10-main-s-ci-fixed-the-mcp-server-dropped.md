## [2026-12-10] build | Main's CI fixed: the MCP server dropped calls after a stall

CI on `62ba6d3` failed on Windows in the M2 soak (`review` never reached Ready for review); an earlier run failed
the same way on `subagents`. The merge it was blamed on changed only a renderer test and docs.

Soak runs pinned to a few CPUs reproduced it: `tools/call` failed with `ECONNRESET` 9 ms after the MCP server's idle
timeout fired on a connection. Node closes idle connections after 5 s; when the process stalls longer, the timer runs
before the waiting request is read. In the app this would lose a permission prompt or `submit_for_review`.

`OideMcpServer` now sets `keepAliveTimeout = 0` ([mcp-server](../pages/mcp-server.md#transport-and-security)). The soak
test is unchanged. With the fix, 12 of 12 pinned runs passed at half of CI's cycle rate or less. Under heavier load
some still failed on start-up time or cycle count, which is the overload itself; none of those looked at lost a call
(one failure's output was overwritten before it was read). The extension host's MCP proxy has the same default and is filed as its own card.
