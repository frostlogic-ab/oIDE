## [2026-12-21] build | spannercg: Set up spannercg on a project's right-click menu

The built-in spannercg extension now has host code (`extensions/spannercg/dist/host.js`, `dist/spannercg.js`) and puts
**Set up spannercg** (`spannercg.setupProject`) on the project right-click menu through `contributes.menus`. It runs
`spannercg index` (the per-project setup in the extension README) in the project's main checkout with `execFile` and
fixed arguments; an npm `.cmd` shim on Windows goes through `cmd.exe /d /s /c` with only its quoted path. It reports
"not installed" with the npm command, refuses to redo a project that already has `.spannercg/` or a `spannercg.json`
with a `repoId`, and answers "Setting up spannercg…" after 10 s (the host times commands out at 15 s), logging the
outcome. No new telemetry: the existing project-menu command event already records built-in and ok/error.
Pages: [extensions](../pages/extensions.md).
