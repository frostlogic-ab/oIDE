# Settings

Sections on the left (with **Search settings**), one section on the right. Every control saves as
soon as you change it. Settings are stored per install; some can be overridden per project in the
project's `.oide/` folder, so a team can share them through git.

If a settings file cannot be read (bad JSON, unknown values), an amber banner at the top says which
one; the broken part falls back to defaults.

## Setup

The way back to [first-run setup](/guide/getting-started#the-first-start-setup), at any time. The section list shows how many of the six steps are done.

- **The six steps**, each marked done, skipped or not done. **Set up** or **Change** opens that step, and **Go on with setup** opens the
  first one that is left.
- **Projects**: how many of its five parts each project has ("2 of 5 parts set up"). **Go on** opens the project's
  [setup list](#projects).
- **Show unfinished setup in the status bar**: the reminder after you left setup with steps open. It goes away by itself once every step is done.

If you used oIDE before setup existed, setup never opens by itself and the reminder is off. You can still go through it from here.

## Claude Code

The CLI status card (found and signed in, not signed in, not found, or a version outside the tested
range), **Check again**, **Sign in** (opens a terminal running `claude`), **CLI path**, **Default
mode** for new agents, **Allow Bypass permissions** (on by default, so an agent can be set to Bypass; it never makes Bypass the
default mode, and turning it off moves a Bypass default back to Auto. For Codex and Antigravity it is off by default), and **Extra CLI flags** passed to every agent.

## Models

- **Default focus**: the preset Spawn starts with, or "Custom (last used)".
- **Presets**: edit Cheap, Balanced and Quality (strategy, model and effort per slot), or reset them.
- **Model versions**: per family (Haiku, Sonnet, Opus, Fable), **Latest** (the CLI's alias follows
  new releases) or a pinned version. On Latest, the row shows the model your CLI last ran for that
  family and the CLI version that ran it, once an agent has run on it. When oIDE knows a newer version
  than the one your CLI ran, it says so: update the Claude Code CLI to get it.
- **Your models**: third-party endpoints (a compatible API, a local server, Bedrock, Vertex) with
  **Test connection**. API keys go to the OS keychain and are never shown again. You can
  [move them into the vault](/guide/screens/vault#move-your-model-keys-here). Custom models can
  be used for the lead agent only.

## Agents

**Max running** (1 to 32, default 3, one limit for the whole computer across every account and CLI; the rest wait in a queue), **worktree location** (oIDE's app
data folder or next to the repo), **clean up worktrees** (after 7 days, right away, or never),
**context warning** and **/compact suggestion** levels, **notifications** (needs permission, ready
for review, error) and how often to **fetch remotes** (0 turns it off).

**Verify work before review** runs your project's checks, and optionally an independent reviewer, when an
agent submits, and sends failures back to the agent, up to a number of rounds you choose (default 3).
See [Worktrees and review](/guide/worktrees-and-review#the-verification-gate).

**How work lands** is chosen per project, under **Settings > Projects** (see below).

## Techniques

Reusable instructions added to new agents, for all projects or for one project (saved in its
`.oide/techniques.json`). Each has a name, text, placement (**first message** or **system prompt**)
and whether it is on by default. Built in: Adversarial review (on), Full docs and tests (off),
Quality gates must pass (on). "What a new agent receives" previews the result.

## Permissions

**Defaults** for editing files (allow or ask), shell commands (ask or allow) and network (ask, allow
or block). **Rules for** a project: always allowed and always denied rules, saved in the project's
`.oide/permissions.json`. See [Agents and permissions](/guide/agents-and-permissions).

## Projects

Open projects with their path and a **Trusted** checkbox, plus problems in their `.oide/` files.
Turning **Trusted** on asks first, with the same question as opening a folder. A project's panel opens on click.

**The setup list** is at the top of the panel: Trust, Dependencies, Checks, How work lands and Board, the
[five parts](/guide/getting-started#its-setup-list) Autopilot needs, each with the button that does it. **Hide** puts the list away on
this computer; **Settings › Setup** opens it again.

**Checks** are commands oIDE runs on an agent's work before review, such as typecheck, lint and tests. They are saved in the project's
`.oide/checks.json`, so a team shares them. Each has a name, a command and a time limit in seconds, and they run in the order of the list. While a trusted
project has none, oIDE shows the ones it finds in the project's scripts: **Add** or **Add all** fills the list. **Save checks** shows
every command and asks you first; nothing runs before you accept. If the list changes in the repository, you accept it again.
**Rerun only the failing test files** sets an optional second command for a test check that failed.

**Setup command** runs once in each new worktree, for example `npm install`. It is saved as `setup` in the project's
`.oide/config.json`, and oIDE shows you the command and asks before it saves. Without one, oIDE installs from the project's lockfile. With neither, new worktrees
start without dependencies.

For each trusted project, **How work lands** says what oIDE does once an agent's work is Verified:

| Option | What oIDE does |
| --- | --- |
| **Manual** (default) | Nothing lands without a click: you open the pull request or merge from Review. |
| **Pull request** | Opens the agent's pull request, or pushes to the one already open. Your forge's CI and your team's rules take over. Under it: **Ask the forge to merge verified pull requests**. Needs the GitHub CLI and a remote. |
| **Merge into main** | No pull request. oIDE merges main into the work, runs your project's checks on that merged tree, and merges it into main and pushes only if they pass. Under it: **And push main**, and **Check up to N Verified changes together** (4; 1 is one at a time). Needs declared checks; the first time, oIDE asks you to confirm. |

The choice is kept on this computer; nothing in the repository can change it. See
[Worktrees and review](/guide/worktrees-and-review#how-work-lands).

## Updates

| Control | What it does |
| --- | --- |
| Channel | **Stable** (default) or **Beta**. Beta also receives stable releases. |
| Check automatically | On by default: looks 15 seconds after startup and every 6 hours. |
| Download automatically | On by default: a new version downloads in the background as soon as it is found. Off: the **Update** button next to the logo downloads it. |
| Install when oIDE closes | On by default: a downloaded update installs when you quit oIDE, after agents stop. Off: it waits for **Restart to update**. |
| Check now | Looks for a newer release on GitHub Releases. |
| Current version | The version you are running. |
| Last check | When oIDE last looked. |

By default, an update that oIDE finds downloads in the background and installs when you quit oIDE. To
move to the new version at once, click **Restart to update** here, or the **Update** button next to the
logo, and confirm: running agents stop and resume after the restart. oIDE never restarts by itself to
update. Moving from Beta back to Stable keeps your version until a newer stable release ships; oIDE
never downgrades.
Updates are off in development builds and portable zips. Releases are published as drafts first, so
an update reaches you only after a maintainer publishes the release.

How each kind of build updates:

| Build | Updates |
| --- | --- |
| Windows (NSIS installer) | Downloads and installs in place. Unsigned builds work, but SmartScreen may warn when the new version first runs. |
| macOS | Signed builds install in place. Unsigned builds cannot install updates themselves (macOS requires a signed app), so oIDE shows the new version with a link to its release page; download it and replace the app. |
| Linux AppImage | Updates in place. |
| Linux .deb / .rpm | Update through your package manager; oIDE does not replace package-managed files. |

## Artifacts & claude.ai

Where artifacts live, and a reminder that a claude.ai link is retrieved by an agent with your Claude Code
CLI and kept as a copy: **Update** gets the latest version, and nothing syncs on its own.

**History › Versions kept per artifact** (default 50) sets how many versions each artifact keeps, from 5
to 1000, or turn on **Keep all**. Older versions are deleted at each artifact's next save; boards keep at
most 200 whatever you choose. For artifacts shared with the team the deletions show up in git. Lowering
the number asks first, because the deleted versions cannot be brought back.

## Extensions

An extension that works in the background shows its status under its name: what it is doing, how far it is,
what failed, and buttons for what to do next. There is one line for the extension and one per project. An
extension that stopped after an error has a **Restart** button.

With [SpannerCG](/guide/spannercg) turned on, its line shows the install and the database, with **Install** and **Use local Spanner
Omni**, and **Connect to Cloud Spanner** once you filled in a Cloud Spanner setting. Each project's line shows "Indexing…", "Up to date" with the last sync, the number of files and
symbols, or what failed, with **Cancel** or **Retry**. `spannercg.autoSync` turns the automatic updates off.

**Marketplace index URL**, empty by default: the Marketplace then lists only the extensions built into
oIDE and downloads no list. Set an https address to also list the extensions an index offers; oIDE
asks you to confirm it, because whoever controls that address decides what you are offered.

The settings that extensions you turned on contribute (for example Browser preview's default URL).
Secret fields are password inputs: the value goes to the OS keychain and is never shown again.

## Keyboard shortcuts

Every shortcut with its key. **Change** records the next key combination (Esc cancels); a combination
another action already uses shows a warning, and saving takes it from that action. **Reset** goes
back to the built-in keys.

## Appearance

The accent colour: blue `#7AA2F7` (default), green, violet or amber, plus any themes from extensions
you turned on.

## Notifications

Only when oIDE [runs on a server](../run-on-a-server.md#get-notifications-on-your-phone): turn on notifications for the device you are
on, see every device that gets them, send a test and remove one. In the desktop app, the notification switches are under **Agents**.

## Privacy

**Share anonymous usage analytics** and **Send crash and error reports**: both off until you turn
them on (oIDE asks once, when you leave setup for the first time; if you close the question it may ask on one
more launch, then never). They send how the app is used and what went wrong, never your code, prompts, paths or project
information. Turning a switch off stops sending at once. **See what's sent** lists every event oIDE can
send. Details: [Privacy and telemetry](../privacy.md).

**Save crash reports on this computer** is off by default. Those reports stay on your computer with
paths, prompts and code removed; nothing is uploaded by this switch, and you can copy one into a bug
report yourself. oIDE never reads, stores or sends your Claude credentials; prompts, code and
paths stay on your computer.

## Diagnostics

What oIDE found at startup: whether it got your login shell's `PATH` (**Shell PATH**), the CLI and
whether its version is in the tested range, git (2.38+), `gh`, Node, the OS keychain, the database,
the MCP port and the logs. **Copy report** copies a redacted
report that is safe to paste into a bug report; **Open logs folder** opens oIDE's log folder.

Details: [screen-settings](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-settings.md).
