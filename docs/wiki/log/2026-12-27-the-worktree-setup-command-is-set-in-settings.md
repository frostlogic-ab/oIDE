## [2026-12-27] build | The worktree setup command is set in Settings

Without a setup command (or a lockfile), checks fail in new worktrees for reasons that have nothing to do with the work, and
the only way to set one was to edit `.oide/config.json` by hand.

- Settings › Projects has a **Setup command** field, with the lockfile's install as the suggestion
  ([screen-settings](../pages/screen-settings.md#setup-command)).
- `settings.saveProjectSetup` writes it: trusted projects only, and main shows the whole new command in a native dialog first
  ([security](../pages/security.md#setup-command)). It is in `CONFIRM_COMMANDS` for the orchestrator.
- The readiness panel's Checks station and the Autopilot screen's Setup stage open the field
  ([autopilot](../pages/autopilot.md#setup-readiness)).
- Writing `config.json` now keeps keys this version does not know ([storage](../pages/storage.md)).
- Telemetry: `project_setup_saved` ([telemetry](../pages/telemetry.md)).
