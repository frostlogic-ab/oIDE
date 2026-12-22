## [2026-12-22] decision | oIDE sets up and runs spannercg (ADR)

Recorded spannercg 0.1.19 and Spanner Omni 2026.r4-lts.1 on Windows, with the main runs again on Linux in a container
([raw/spannercg](../raw/spannercg/README.md)), and settled how oIDE runs them in
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md): a pinned private install, the local index as the default,
Spanner Omni only after the person accepts its licence and only in oIDE's own container, and
`serve --mcp --path <main checkout>` as the one way to name the project. Corrected the extension README where the
recordings differ: the config folder on Windows, the git origin match, worktrees, `sync`, and exit codes.
Not recorded: macOS, Podman, Cloud Spanner. No telemetry: nothing in the app changed.
Pages: [extensions](../pages/extensions.md).
