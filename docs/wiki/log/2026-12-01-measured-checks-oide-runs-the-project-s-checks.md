## [2026-12-01] build | Measured checks: oIDE runs the project's checks on an agent's work

First card of the verification gate. Until now "Checks the agent ran" was only the agent's claim.
oIDE now runs the commands a project declares in `.oide/checks.json` in the agent's worktree and
shows the measured result in Review and on the Wall tile.

- Commands come from the project's main checkout (never the agent's worktree copy) and run only after
  a person accepted the list on this machine (sha256 kept in `ui_state`); trusted projects only.
- `ChecksService` runs them in order, with timeouts, process-tree kill, 64 KB of plain-text output
  per check under `<userData>/check-output/`, at most 2 runs at once, cancelled when the agent works
  again, stops, is archived or removed, and on quit. Runs on submit (setting
  `agents.verification.checks`, on by default) or by hand.
- `worktreeFingerprint` (`packages/git/src/fingerprint.ts`) records what was checked; Review says
  "Changed since these checks ran".
- Telemetry: `checks_run` and the setting key; no names, commands or output.
- Not done: fix loop, reviewer, Verified state (later gate cards). `.oide/setup` keeps the same
  exposure as before.

Pages: [verification](../pages/verification.md) (new), [screen-review](../pages/screen-review.md),
[screen-settings](../pages/screen-settings.md), [storage](../pages/storage.md),
[git-worktrees](../pages/git-worktrees.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md). Decision: [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md).
Docs site: `guide/worktrees-and-review.md`, `guide/security-model.md`.
