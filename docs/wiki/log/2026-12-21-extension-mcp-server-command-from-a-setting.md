## [2026-12-21] build | Extension MCP server command from a setting

An extension's `oide.mcpServers.<name>.command` may now be exactly `${setting:<key>}`, naming one of
its own non-secret string settings. `parseManifest` refuses undeclared, secret or non-string keys and
placeholders that are only part of the command; `resolveManifest` keeps the key as `commandSetting`;
`buildMcpConfig` fills in the stored value, else the declared default, else leaves the server out with
a warning. `ExtensionsService.agentConfig` passes the host services' settings getter to
`resolveAgentMcpConfig`. Built-in spannercg now starts `${setting:spannercg.path}`, so someone whose
CLI is not on PATH can point agents at it in Settings › Extensions (default still `spannercg` from PATH).
Pages: [extensions](../pages/extensions.md).
