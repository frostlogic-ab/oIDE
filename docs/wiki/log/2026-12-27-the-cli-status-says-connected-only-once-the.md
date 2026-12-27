## [2026-12-27] build | The CLI status says Connected only once the sign-in is confirmed

The status bar showed a green dot and "Connected" as soon as a CLI was found, while `CliInfo.signedIn` was still
`unknown` (for Claude Code, until an agent has run), so a signed-out person learned it from a failed agent. Found but
not confirmed is now its own state for all three CLIs: a neutral dot with "Checking sign-in…" while a detection runs
(`checking` in `useCli`, `useAgy` and `useCodex`) or "Sign-in not checked". Connected needs `signedIn: 'yes'`; signed
out is unchanged. The status cards in Settings use the same states and are neutral instead of green. Nothing holds a
start on the unknown state. No new telemetry: the state is display only. Pages:
[claude-accounts](../pages/claude-accounts.md), [desktop-shell](../pages/desktop-shell.md),
[screen-settings](../pages/screen-settings.md).
