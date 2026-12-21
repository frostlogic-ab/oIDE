## [2026-12-21] build | Built-in spannercg extension, off by default

New built-in `@oide/ext-spannercg` (`extensions/spannercg/`), the first to use `oide.defaultEnabled: false`:
it ships off and, once a person turns it on globally or for a project, gives that project's agents the
user's own [SpannerCG](https://github.com/cloudspannerecosystem/spannercg) MCP server
(`spannercg serve --mcp`, from PATH). Read from upstream 0.1.19 (README, `src/mcp/tools.ts`, the CLI
and its installer): every one of its nine tools is read-only (`readOnlyHint: true`), so all are labelled
`read`; it has no tool that writes or runs DDL/DML. `extensions/spannercg/README.md` records the install
(`npm i -g @google-cloud/spannercg`), machine setup (`spannercg connect` / `setup`), per-project setup
(`census`, `index` writing `spannercg.json` and `.spannercg/`) and the tools. Manifest only, no host
code; setting `spannercg.path` is for the separate "Set up spannercg" project command card. Agents start
the MCP server by bare name, because a manifest's MCP command cannot read a setting yet.

Telemetry: new `builtin_extension_toggled` (built-in id, on/off, global or project scope) answers whether
people turn on the built-ins that ship off. Bundled Marketplace index rebuilt with five built-ins.

Pages: [extensions](../pages/extensions.md), [telemetry](../pages/telemetry.md).
