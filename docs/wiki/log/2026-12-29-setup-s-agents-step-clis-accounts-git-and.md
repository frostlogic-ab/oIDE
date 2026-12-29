## [2026-12-29] build | Setup's Agents step: CLIs, accounts, git and gh

Step 2 of first-run setup shows a status card for each subscription the person named, the Claude Code accounts when there are
several, and whether git and gh are ready. It draws the cards and the account list of Settings.

- `CliStatusCard` outside Settings is neutral with a coloured dot, as the design has it, and can hold the account list.
- `git.prAvailable` takes `refresh`: main trusts a "no" of gh for 15 seconds, so Check again right after `gh auth login` still said no.
- Check again finds a git or gh installed while oIDE runs: the version check behind `app.diagnostics` looks where the installers put
  them and puts that folder on oIDE's PATH. Before, only opening a project did, and only for git.
- `MIN_GIT` moved to the protocol package, so the step names the version Diagnostics checks for.
- No new telemetry event: `setup_step_done` and `cli_install_help_used` already answer whether people get past this step.

Pages: [setup](../pages/setup.md), [screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md), [reliability](../pages/reliability.md#startup-diagnostics).
