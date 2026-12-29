## [2026-12-29] build | One status card for all three agent CLIs

The Claude Code, Antigravity and Codex sections of Settings drew the same status card three times. They now share
`CliStatusCard.tsx`, so setup's Agents step can use it too, with a Set path button where no path field is below it.
`codexHealth` and `agyHealth` moved beside `cliHealth` in `stores/cli.ts`, and `AccountsList` can open its Add account
form at once (`startAdding`). Nothing changes in Settings itself. See
[screen-settings](../pages/screen-settings.md#the-cli-status-card).
