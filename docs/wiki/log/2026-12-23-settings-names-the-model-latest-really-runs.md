## [2026-12-23] build | Settings names the model Latest really runs

On Latest oIDE passes a family alias and the CLI picks the model, but Settings › Claude Code › Models printed the newest
entry of oIDE's own list as if it were in use. Now main remembers what each alias ran, from the `init` of Claude Code
agents started with a bare alias (`CliInfo.latestModels`, `ui_state` key `cli:latest-models`), and the row shows that id
with the CLI version that reported it. Before a report no model is named. When the CLI ran a version oIDE knows is not
the newest, the row says to update the CLI, until another CLI version is detected.

Left out: pinned ids, custom models, Codex, Antigravity, Plan mode (the CLI may switch models by itself), and a report of
another family (an agent just moved to the alias while its old process finishes). No new telemetry event.

Pages: [screen-settings](../pages/screen-settings.md), [storage](../pages/storage.md).
