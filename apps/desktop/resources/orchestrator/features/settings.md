---
id: settings
title: Settings and app-level controls
summary: The Settings screen and its sections, plus app-wide things - updates, telemetry consent, diagnostics, What's new, opening links and files, and the native pickers that stay the person's.
areas: [settings, setup, notifications, push, app, updates, telemetry, shell, dialog, web]
screens: [settings]
commands: [settings.get, settings.update, settings.loadErrors, settings.techniques, settings.saveTechnique, settings.deleteTechnique, settings.builtIns, settings.forProject, settings.saveCustomModel, settings.testCustomModel, settings.deleteCustomModel, settings.projectDesignRules, settings.saveProjectDesignRules, setup.get, setup.update, notifications.pause, notifications.resume, push.status, push.test, push.remove, app.info, app.diagnostics, app.openLogsFolder, app.pendingCleanups, app.retryCleanup, app.whatsNew, updates.status, updates.check, updates.download, updates.install, telemetry.status, shell.openExternal, shell.openLink, shell.revealPath, web.browse]
tools: [oide_invoke, oide_commands, ui_open]
stations: [gate, landing, merge, limits]
guide: [screens/settings.md, privacy.md]
---

# Settings and app-level controls

## What it is
Settings has three groups. **Agent CLIs**: Claude Code (CLI status, accounts, default mode, Allow Bypass, extra flags, and a Models tab with presets, model versions and custom models), Antigravity, Codex. **Work**: Agents (Max running, worktrees, notifications, fetch interval, Verify work before review, Autopilot limits, schedules), Orchestrator (its CLI, voice, Bypass all permissions and countdown, events: whether it is told what agents do, and whether at once only what matters now or everything), Techniques, Permissions, Projects (trust, checks, How work lands per project), Artifacts. **App**: Extensions, Keyboard shortcuts, Appearance (accent), Editor (auto save), Notifications (web mode only: push notifications on a phone or another device), Privacy (opt-in analytics and error reports, local crash reports, npm versions), Updates (channel, check, download, install), Diagnostics (CLI, git, gh, node, keychain, database, MCP port, logs; folders waiting to be removed). Every control saves on change; some settings can be overridden per project in its .oide folder. A banner names any settings file that could not be read.

## When not to use it
- To change one agent's mode or model: change that agent, not the default.
- For trust, permission rules, human paths, accounts, Autopilot, schedules or extensions, see their own features; they have dedicated commands.
- Never type an API key, token or password for the person (custom models, extension secrets, a cloud voice key): show them the field with `ui_open`.
- Telemetry consent and Bypass are the person's choices: change them only on their explicit word. The orchestrator's own Bypass all permissions is refused to you even then: open Settings › Orchestrator (`ui_open`, anchor `orchestrator-approvals`) for them to switch it.
- Native pickers (folder, file, CLI binary) are the person's clicks: the orchestrator may open a folder or file picker in drive mode only.

## Needs and produces
Needs nothing; project-level parts need an open, often trusted, project. Produces new defaults for future agents and app behaviour. Some changes still ask natively in main (a CLI path, auto-merge, a marketplace index URL).

## Feeds and is fed by
Settings feed every agent launch (defaults, techniques, models, permissions), Autopilot's readiness stations (gate, landing, merge, limits), schedules, the orchestrator and voice. Diagnostics and What's new are fed by the app itself.

## Cost
No plan quota. Max running (Settings › Agents › Max running, default 3, one limit across the computer) is itself a setting: raising it runs more agents at once and burns the plan faster. Installing an update restarts oIDE: running agents stop and resume afterwards.

## How to drive it
- `settings.get`: the settings as they are now. Give `oide_invoke` a `path` beside the command for the part you need
  ({ command: 'settings.get', path: 'agents.autopilot' }, or one setting: 'agents.maxRunning'). Without it you get only
  the sections and the names of their settings; `full: true` answers every value. A `path` where nothing is set answers
  `value: null` and the names beside it. Read it in the same turn before you say what a setting is (Max running, the gate, landing, any other): the person can change it in the window without you hearing of it. If the read fails, say it could not be checked.
- `settings.get` with the `path`, then `settings.update` with a deep partial patch (countdown; null resets a key).
- `notifications.pause` { minutes } (5 to 1440) or { until: 'tomorrow' } (08:00), and `notifications.resume`: the same pause as the status bar bell (on a phone: More › Status), at once (no countdown), only when the person asks. A pause stops desktop pop-ups, notifications to devices and your own voice; your replies stay in the panel. A second pause replaces the first. Never set it through `settings.update`.
- `push.status`, `push.test` { id }, `push.remove` { id } (countdown) exist only in web mode: the devices that get notifications from the server, a test to one, and taking one off the list. A test is not sent during a pause, and only a few go out an hour. You cannot turn a device on: ask the person to open Settings › Notifications on it. For now the test is the only notification oIDE sends to devices.
- `settings.loadErrors`: broken settings or .oide files.
- `settings.techniques`, `settings.saveTechnique`, `settings.deleteTechnique`, `settings.builtIns`, `settings.forProject`: techniques and a project's effective defaults.
- `settings.saveCustomModel`, `settings.testCustomModel`, `settings.deleteCustomModel`: custom models; the key is the person's to type.
- `settings.projectDesignRules` / `settings.saveProjectDesignRules`: a project's default design rules.
- `setup.get`, `setup.update` { answers } or { tabShown }: the person's answers in first-run setup, and whether unfinished setup shows in the status bar. Answers are wishes; they change no setting. Leave `visited` and `left` to the setup screen.
- `app.info`, `app.diagnostics`, `app.openLogsFolder`, `app.pendingCleanups`, `app.retryCleanup`: version and troubleshooting.
- `app.whatsNew`: what changed since the last version the person ran.
- `updates.status`, `updates.check`, `updates.download`; `updates.install` only after the person says yes (countdown).
- `telemetry.status`: whether analytics are on.
- `shell.openExternal`, `shell.openLink` (unknown links ask first), `shell.revealPath`.
- `web.browse` exists only in web mode (oIDE on a server), for the browser's folder picker: it lists the server's folders and opens nothing. In web mode you are shared by every browser tab, and the person types to you: they cannot talk to you there, but your replies are spoken in the tab they used last.
- `ui_open` on settings, with a section and anchor, shows the exact block.
