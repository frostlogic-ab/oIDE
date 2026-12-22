---
id: extensions-and-marketplace
title: Extensions, the marketplace, panels and deploy targets
summary: Extensions give agents new tools and add commands, panels, settings, themes, languages and deploy targets; the Marketplace installs, updates and turns them on per project.
areas: [extensions]
screens: [marketplace, extension, settings, review]
commands: [extensions.installed, extensions.index, extensions.install, extensions.uninstall, extensions.setEnabled, extensions.setToolEnabled, extensions.addFromFolder, extensions.addFromGit, extensions.runCommand, extensions.uiUrl, extensions.panelMessage, extensions.settings, extensions.setSetting, extensions.runDeployTarget, extensions.projectStates, extensions.runProjectCommand, extensions.statuses, extensions.runStatusAction, extensions.updates, extensions.update]
tools: [oide_invoke, oide_commands, ui_open]
stations: []
guide: [screens/marketplace.md]
---

# Extensions, the marketplace, panels and deploy targets

## What it is
An extension adds abilities to oIDE and its agents: agent tools (through MCP servers), commands in the command bar, panels (a tab in Focus's inspector, or a full screen with its own rail button), settings, themes, techniques, artifact types, languages and deploy targets (an action in Review's summary, above Open pull request). The Marketplace lists extensions by category with each tool's risk label: "read only" tools are pre-allowed where the extension is on, "asks first" tools always prompt. Add custom brings any MCP server (a URL, one found in other apps on this computer, a local command or JSON) or an extension from a folder or git. Best when agents keep needing the same outside ability.

## When not to use it
- A one-off instruction for agents: a technique (Settings › Techniques) is lighter.
- A command an agent can run with its shell: no extension needed; save a permission rule if it asks every time.
- Custom tools and git or folder extensions are not reviewed: add them only when the person knows and trusts the source.
- Never type secrets into extension settings for the person: secret fields go to the OS keychain and are the person's to fill.

## Needs and produces
Installing downloads the package, checks its integrity against the index and never runs install scripts; the person sees every tool, its risk label and declared capabilities before consenting. Turning an extension on the first time asks natively; an update that adds tools or capabilities asks again. Extensions turn on in trusted projects only. Produces tools for new agents, commands, panels and deploy actions; extension UI runs in sandboxed frames and host code in a separate process.

## Feeds and is fed by
The marketplace index (bundled, or an https index URL set in Settings › Extensions) feeds the list. Extensions feed Spawn's tools, Focus's inspector, the command bar, Review (deploy targets) and Settings › Appearance (themes). A project's shared extensions file can ask for extensions the team wants on.

## Cost
No plan quota by itself; tools an agent calls spend that agent's turn. No Max running slot (Settings › Agents › Max running, default 3, one limit across the computer). Each tool an agent has adds to its context.

## How to drive it
- `extensions.index` / `extensions.installed` / `extensions.updates`: what is offered, installed and updatable.
- `extensions.install`, `extensions.update`, `extensions.uninstall`: countdown, then the person's native consent.
- `extensions.setEnabled`: on or off, for all projects or one; `extensions.setToolEnabled`: one tool.
- `extensions.addFromFolder`: only with a folder the person picked or one already open; otherwise ask them to add it in the window. `extensions.addFromGit`: countdown, then a native confirmation.
- `extensions.runCommand`, `extensions.runDeployTarget`, `extensions.runProjectCommand`: run code; countdown, and only when the person asked.
- `extensions.statuses`: what extensions are doing now, their progress and errors, overall and per project. `extensions.runStatusAction`: an action such a status offers; countdown.
- `extensions.projectStates`: the state extensions gave each project; it only decides which of their items a project's right-click menu shows.
- `extensions.settings` / `extensions.setSetting`: read and change settings (never secrets for the person).
- `extensions.uiUrl` and `extensions.panelMessage` serve panels for the window.
- `ui_open` on the marketplace screen shows the list.
