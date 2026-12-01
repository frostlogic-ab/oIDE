# ADR 0031: Allow Bypass is on by default

- Status: accepted
- Date: 2026-12-01
- Changes: the default of Settings › Claude Code › Allow Bypass permissions (`claude.allowBypass`),
  which was off. The build brief does not set a default; it only says Bypass is offered when the
  setting is on.

## Context
Every oIDE agent already works in its own git worktree by default, and Bypass is always refused for
agents in the project folder. With Allow Bypass off, a new user had to find the setting before the
Bypass card showed up in Spawn or in the Focus mode menu, and agents were launched without
`--allow-dangerously-skip-permissions`, so a running agent could not switch to Bypass live.

## Decision
- `claude.allowBypass` defaults to `true` in the settings schema (`packages/protocol/src/settings.ts`).
- Antigravity's own Allow Bypass (`antigravity.allowBypass`, [ADR 0030](0030-agent-cli-providers-and-antigravity-over-acp.md))
  stays off by default; this decision covers Claude Code agents only.
- Nothing else changes: the default permission mode stays Auto, Bypass is still only picked on
  purpose, still refused in the project folder (Spawn, supervisor, `buildLaunch`, WorktreeProvider),
  and turning the setting off still refuses Bypass everywhere and moves a Bypass default back to Auto.

## Consequences
- New profiles (and stored settings without the key) offer Bypass in Spawn and the Focus mode menu,
  show the Bypass warning in Settings, and launch worktree agents with
  `--allow-dangerously-skip-permissions` so they can switch to Bypass without a restart.
- Existing profiles keep the value they stored: settings are saved whole, so a stored `false` stays
  off. Users who want it turn it on in Settings.
- A trusted project's `.oide/config.json` can now select Bypass as its default mode unless the user
  turns Allow Bypass off.
