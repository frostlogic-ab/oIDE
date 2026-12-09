## [2026-12-09] decision | Settings oIDE saved to the main checkout never hold the merge queue

Nothing had landed since 2026-12-08 15:50 UTC: 27 Verified cards waited because Settings › Design rules ("use for
the whole project") wrote `designRules` into the main checkout's `.oide/config.json`, nobody committed it, and the
local merge queue's `localMainCheck` counted it as `main_dirty` for the whole project.

Decision (ADR 0038 amendment 2026-12-09):

- `OideFilesWritten` (`packages/store/src/oide-files-written.ts`) records the sha-256 of every write oIDE makes to
  a project's `.oide/config.json`, `permissions.json` and `techniques.json`, per project folder, in `ui_state`.
  `SettingsService` writes through it, so every caller (design rules, Paths that always need a person,
  Permissions, Techniques) is covered.
- `localMainCheck` lets those files be uncommitted while their content still hashes to the record (an unstaged
  change or a new file only). A hand edit holds again; `.oide/checks.json` always holds.
- A branch that changes such a file is refused by git (no auto-stash): one warning names the file, that agent is
  skipped, the queue moves on. Once a person commits the file (its local state changes), the agent is tried again. Telemetry outcome `blocked_uncommitted`.
- Settings says under each of those controls that the setting is saved to `.oide/<file>` in the project folder,
  to commit to share it with the team.

Pages: [verification](../pages/verification.md), [git-worktrees](../pages/git-worktrees.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md).
