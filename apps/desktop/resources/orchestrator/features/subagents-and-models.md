---
id: subagents-and-models
title: Subagents, models and custom servers
summary: Which model and effort an agent and its CLI subagents use, custom model endpoints for the lead, and the custom MCP servers the person adds as tools.
areas: [agents, custom]
screens: [spawn, focus, settings]
commands: [agents.setModel, agents.stopSubagent, settings.saveCustomModel, settings.testCustomModel, custom.list, custom.save, custom.remove, custom.probeUrl, custom.probeCommand, custom.scanImports, custom.importSelected, custom.authorize]
tools: [oide_invoke, ui_open]
stations: []
guide: [agents-and-permissions.md, screens/spawn.md, screens/settings.md]
---

# Subagents, models and custom servers

## What it is
A Claude Code agent's lead can hand parts of its task to subagents through the CLI's own Agent tool; oIDE never starts subagents itself. It shows each one on the Wall tile and in Focus (status, model, transcript, tokens).

The model strategy decides who runs on what: one model, a separate subagent model, or routed (the lead picks a simple, standard or complex subagent, each with its own model and effort). Presets: Cheap (Sonnet leads, Haiku subagents), Balanced (Opus leads and routes: simple to Haiku, standard to Sonnet, complex to Opus), Quality (Opus everywhere at maximum effort). Model versions are Latest or pinned per family.

Custom models ("Your models" in Settings › Claude Code › Models) are third-party endpoints (a compatible API, a local server, Bedrock, Vertex), usable for the lead only. The `custom` command area is something else: custom MCP servers the person adds (by URL, a local command or JSON, or imported from other tools' config), whose tools agents can then use.

## When not to use it
- A small, clear task: the project's default preset is fine; do not tune models.
- Antigravity and Codex agents have no presets, routed or subagent strategies, or custom models: pick a model from that CLI's own list instead.
- To give an agent a tool, prefer an extension from the marketplace before a custom server.

## Needs and produces
Needs a CLI that supports the controls (effort and routed subagents are hidden otherwise). A custom model needs its endpoint and key; the key goes to the OS keychain, or to the Vault once the person moved the model keys there. Produces a lead and subagents on the chosen models, and the share of tokens subagents used.

## Feeds and is fed by
Fed by Spawn's Models and Advanced model settings and by Settings › Claude Code › Models. Feeds every agent's cost and quality, and the reviewer's model in the verification gate.

## Cost
Subagents run inside the agent's own CLI process, but their tokens come out of the same plan. Opus and maximum effort spend quota fastest; Haiku least. A custom model runs on the person's own endpoint and key, not on the Claude plan.

## How to drive it
- `agents.setModel`: another model or effort for the lead from the next turn; refused for an agent on a custom model.
- `agents.stopSubagent`: stop one subagent; it takes effect at its next tool call that needs a permission.
- `settings.saveCustomModel`: add or edit a custom model (waits for the person's confirmation); `settings.testCustomModel` tests its connection.
- `custom.list`: the person's custom MCP servers; `custom.save` and `custom.remove` change them after the person confirms.
- `custom.probeUrl`, `custom.scanImports`: look at a server URL or find servers in other tools' config; `custom.probeCommand` and `custom.importSelected` wait for confirmation, and a local command runs only after a native one too.
- `custom.authorize`: a remote server's own OAuth sign-in in the system browser.
- `ui_open` to Settings: the person enters keys themselves.
