## [2026-12-21] build | Built-in extensions can ship off by default

The `oide` manifest gains `defaultEnabled` (boolean, default `true`). `discoverBuiltins` now sets a
newly discovered built-in's `enabledGlobally` from it, so a built-in that starts an MCP server or
needs a CLI most people lack (the planned spannercg extension) can ship inside oIDE but stay off
until a person turns it on in Marketplace. `ExtensionRegistry.load()` still keeps a stored record's
enable state, so a built-in turned on stays on across restarts, and the four shipped built-ins (which
omit the field) stay on. Marketplace and folder extensions ignore the field; they always start off.
Pages: [extensions](../pages/extensions.md).
