## [2026-12-27] build | Settings shows how to install a missing agent CLI

Settings › Claude Code, Antigravity and Codex said that the CLI was not found, but not how to get it. The status card now
shows the vendor's install command for the operating system oIDE (or its web server) runs on, with Copy, a link to the
vendor's page, then Check again.

- `AGENT_CLI_INSTALL` and `cliInstallCommand` in `packages/protocol/src/agent.ts`. Sources, read 2026-12-27:
  code.claude.com/docs/en/setup, antigravity.google/docs/cli, github.com/openai/codex (README; OpenAI's Codex docs page
  did not clearly show a command for each system).
- The three installers' target folders are ones detection already tries, so Check again needs no restart.
- `antigravity.google/docs/cli` joined the external-link allow-list, as that one page only.
- New event `cli_install_help_used`. oIDE never runs an installer.

Pages: [screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md), [security](../pages/security.md).
