## [2026-12-27] build | Checking Claude Code again after a sign-in clears Signed out

After an auth error, closing Claude Code's sign-in dialog and Check again in Settings only ran a plain detection, which
keeps a known "signed out"; opening the sign-in already cleared it, but an auth error reported since, or a sign-in made
in another terminal, did not go away until an agent ran. `CliService.recheck()` now works as for Antigravity and Codex:
`no` becomes `unknown`, then it detects, and an auth error meanwhile wins. `providers.detect` with `refresh` uses it for
Claude Code and clears the default account's `no` too, so the status card and the account row in Settings agree and
Autopilot does not hold on it. Plain detection and the sign-in of an extra account keep it. No new telemetry: nothing
new is asked or shown. Page: [claude-accounts](../pages/claude-accounts.md).
