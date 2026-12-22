## [2026-12-22] build | spannercg: install the CLI from oIDE after asking

Turning the spannercg extension on is now enough: it uses the CLI the person has (setting, then PATH) or asks once and
installs the pinned 0.1.19 into its own data folder with the person's npm and a committed lockfile, as ADR 0065 decided.
New agents start that copy through `spannercg.path`. Progress, failures and Install, Retry and Update show as the
extension's status.

Checked by hand on Windows in the real app, with a PATH that had Node.js and npm but no spannercg and the question answered
by `OIDE_E2E_CONFIRM=accept`: the status ended at "spannercg 0.1.19 is installed", `spannercg.path` held the copy, and its
launcher answered an MCP `initialize`. Without a network, real npm 11.6.2 gives no error code ("Exit handler never
called!"), so the reason is read from its `http` log lines. Not tried by hand: macOS, Linux, the native dialog itself, a
full disk and a policy block (stand-in npm only). No new telemetry event: `builtin_extension_status` covers it.

Pages: [extensions](../pages/extensions.md), [security](../pages/security.md).
