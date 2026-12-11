## [2026-12-11] build | Extension MCP proxy keeps idle connections open

The extension host's `McpProxy` now sets `keepAliveTimeout = 0` on its HTTP server, as `OideMcpServer`
already does. With Node's 5 s default, a stall in the extension host longer than that let Node reset a
kept-alive connection whose next request already waited on it, so the agent's extension tool call failed
with ECONNRESET. A test checks the proxy no longer advertises `Keep-Alive: timeout=N`.
Page: [marketplace](../pages/marketplace.md) (Loopback proxy).
