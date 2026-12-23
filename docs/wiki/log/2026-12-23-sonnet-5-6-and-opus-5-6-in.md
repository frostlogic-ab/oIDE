## [2026-12-23] build | Sonnet 5.6 and Opus 5.6 in the model versions and context windows

Checked the real CLI 2.1.354: `sonnet` and `opus` resolve to `claude-sonnet-5-6` and `claude-opus-5-6`, each with a
1,000,000 token window ([cli-integration](../pages/cli-integration.md), "Model aliases and windows").

- `KNOWN_MODEL_VERSIONS` lists 5.6 first for Sonnet and Opus, so Settings names it under Latest, and Settings and Spawn
  can pin it. Older versions stay, so existing pins still work. Latest still sends the family alias.
- `CONTEXT_WINDOWS` knows both ids, so the context ring no longer measures a first turn against 200,000
  ([agent-supervisor](../pages/agent-supervisor.md)).
- Settings › Claude Code › Models said its list came from the CLI. It now says that the CLI picks the model on Latest
  and that the versions listed are the ones this oIDE release knows.

Telemetry: no new event. Agent events carry the model family only (`modelFamilyOf`), which already covers 5.6.
