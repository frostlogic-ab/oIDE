## [2026-11-30] decision | Unpackaged runs use their own profile

`pnpm dev` with the installed oIDE running never ran the worktree's code. Both used the same
userData folder (`<appData>/oIDE`), so the dev run lost the single-instance lock, asked the installed
app for a window and exited. Unpackaged runs now default to `<appData>/oIDE Dev`
(`apps/desktop/src/main/profile.ts`); `OIDE_USER_DATA` still overrides it. ADR 0029 changes the last
consequence of ADR 0019. Pages: [desktop-shell](../pages/desktop-shell.md).
