# Getting started

oIDE runs Claude Code agents for you, but it does not contain Claude Code. You bring your own
installed and signed-in `claude` CLI; oIDE starts it, one process per agent, and shows what every
agent is doing.

## Requirements

| What | Version | Notes |
| --- | --- | --- |
| [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) | 2.1.x tested | Installed and signed in. oIDE warns when your version is outside the tested range (2.1.0 to 2.99.99). |
| Antigravity CLI `agy` | optional, 1.5 or later | For Antigravity agents. Installed and signed in with Google. |
| Codex CLI `codex` | optional, 0.172 or later | For Codex agents (OpenAI). Installed and signed in (`codex login`). |
| git | 2.38 or newer | Needed for worktrees and for `git merge-tree --write-tree` (conflict prediction). |
| GitHub CLI `gh` | optional | Only for opening and showing pull requests. Run `gh auth login` once. |
| OS | Windows 10/11, macOS 12+, Linux | x64 and arm64. |

## Install

Installers for Windows, macOS and Linux are built by CI for every release and
published on [GitHub Releases](https://github.com/frostlogic-ab/oIDE/releases) (the newest is always at
[releases/latest](https://github.com/frostlogic-ab/oIDE/releases/latest)). You can also
[build from source](#build-from-source).

The links below always download the newest stable release. Each release has every file twice: with
the version in its name (`oIDE-<version>-win-x64.exe`) and without it (`oIDE-win-x64.exe`); they are
the same file and both are in `SHA256SUMS`.

| OS | Download | Install |
| --- | --- | --- |
| Windows | [x64 installer](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-win-x64.exe), [ARM64 installer](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-win-arm64.exe), or the `.zip` ([x64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-win-x64.zip), [ARM64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-win-arm64.zip)) | Per-user NSIS installer; you can choose the folder. |
| macOS | [Apple silicon .dmg](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-mac-arm64.dmg) or [Intel .dmg](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-mac-x64.dmg) | Drag oIDE to Applications. |
| Linux | `.AppImage` ([x64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-x64.AppImage), [arm64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-arm64.AppImage)), `.deb` ([x64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-x64.deb), [arm64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-arm64.deb)) or `.rpm` ([x64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-x64.rpm), [arm64](https://github.com/frostlogic-ab/oIDE/releases/latest/download/oIDE-linux-arm64.rpm)) | See below. |

### Unsigned builds

Until the project has code-signing accounts, installers are **not signed**. Your OS will warn you.
Only install builds you downloaded from the project's own Releases page.

**Windows (SmartScreen).** "Windows protected your PC" appears on first run. Click **More info**,
check that the file name matches what you downloaded, then **Run anyway**.

**macOS (Gatekeeper).** macOS refuses to open an app from an unidentified developer. Either:

- Try to open oIDE once, then open **System Settings > Privacy & Security**, scroll to the message
  about oIDE and click **Open Anyway**. On older macOS versions, right-click (or Control-click) the
  app in Finder and choose **Open**.
- Or remove the quarantine flag in a terminal:

  ```sh
  xattr -dr com.apple.quarantine /Applications/oIDE.app
  ```

**Linux.**

```sh
# AppImage: make it executable and run it (some distributions need libfuse2)
chmod +x oIDE-<version>-linux-x86_64.AppImage
./oIDE-<version>-linux-x86_64.AppImage

# Debian / Ubuntu
sudo apt install ./oIDE-<version>-linux-amd64.deb

# Fedora / RHEL
sudo dnf install ./oIDE-<version>-linux-x86_64.rpm
```

How updates reach each kind of build is described under
[Settings > Updates](/guide/screens/settings#updates).

### Build from source

```sh
git clone https://github.com/frostlogic-ab/oIDE.git
cd oide
pnpm install
pnpm dev                              # run the app with hot reload
pnpm --filter @oide/desktop dist      # or build an unsigned installer for this OS
```

You need Node 22 or newer and pnpm 9. See [Contributing](/contributing).

## The first start: setup

The first time you open oIDE, it opens **Set up oIDE**. Six steps take you from a fresh install to agents that can work. Every step is
optional, and nothing is set until you choose it.

| Step | What you do there |
| --- | --- |
| **How you work** | Say which subscriptions you have, how agents should work for you, how finished work should land and what matters more to you. Your answers change no setting. They decide what the later steps suggest. |
| **Agents** | See whether oIDE found your agent CLIs, and [sign in](#sign-in-to-your-agent-clis). It also looks for git and the GitHub CLI. |
| **Voice** | Switch the orchestrator on. It is the one agent you talk to: it starts the others and tells you when something needs you. **Set up voice** downloads what it needs (about 315 MB), then you try it on the page. You can also use a cloud voice with your own API key, or choose **I'd rather type**. |
| **Suggested settings** | A few settings that fit your answers, each with its reason. Use them one by one or all at once, or leave them. |
| **Vault** | Create an encrypted place for the tokens, logins and SSH keys agents may ask for. Agents work without one. See [Vault](/guide/screens/vault). |
| **First project** | Open, clone or create a git repository. See [Your first project](#your-first-project). |

The last page, **Ready**, says what works now and what is left.

### Skip it, and come back

**Skip this step** goes on to the next one. **Skip setup**, at the top right, leaves from any step. Then you can go on at any time:

- **In the status bar**: while steps are open, **Setup, 2 of 6 done** goes on where you left off. On a phone it is above the bottom bar. The **×** hides it.
- **In Settings › Setup**: every step, each project's setup, and the switch that shows the status bar reminder again.
- **In the command bar** (Ctrl/Cmd+K): **Set up oIDE**.

What you set elsewhere in oIDE counts too: a project you open from Agents ticks off **First project**.

When you leave setup, oIDE asks once whether it may send anonymous usage and crash reports. See [Privacy and telemetry](/guide/privacy).

### Sign in to your agent CLIs

oIDE has no login screen. You sign in inside the CLI, in its maker's own flow, and oIDE never sees the credentials. The **Agents** step
shows a card for each CLI:

- **Not signed in**: click **Sign in**. oIDE opens a terminal that runs your own `claude`, `codex login` or `agy`.
- **Not found**: the card has the maker's install command. Run it in a terminal, then click **Check again**. If the CLI is somewhere
  oIDE does not look, set its path in the CLI's section in Settings.
- **Sign-in not checked**: nothing is wrong. If the CLI works in your terminal, it is signed in. oIDE knows for sure once an agent has run.

You need one CLI. Once oIDE finds more than one, Spawn shows an **Agent CLI** picker. Codex and Antigravity agents always work in their
own worktree, ask before commands through oIDE's usual prompts, and count toward the same **Max running**: one limit for the whole
computer, across every account and CLI. You find the same cards later in **Settings > Claude Code**, **Codex** and **Antigravity**.

## Your first project

A project is a git repository. Add the first one in the **First project** step, and more with the **+** in the Projects sidebar on Agents (this guide
calls that screen the [Wall](/guide/screens/wall)).
Both have the same three ways:

- **Open folder**: pick a git repository on your computer. A folder without git can be initialized right there (optionally committing
  its files as the first commit).
- **Clone repository**: paste an https or ssh URL (or `owner/repo` for GitHub), or pick one of your GitHub repositories when the GitHub
  CLI (`gh`) is signed in. Choose where it goes; oIDE shows git's progress and you can cancel. Your own git sign-in is used (credential
  manager, SSH keys, `gh auth setup-git`); oIDE never asks for passwords.
- **New repository**: a name and a location. oIDE runs `git init` on `main` and makes a first commit (with a README, or empty), so agents
  have a base to branch from. Git needs your name and email set (`git config --global user.name` / `user.email`).

oIDE then asks whether you **trust** the project (a repository you just created is trusted). Trust only repositories you know: an
untrusted project cannot run its setup command or checks, pre-approve tools through `.oide/permissions.json`, start project MCP servers
or turn on extensions. You can change this later in **Settings > Projects**.

### Its setup list

The project's settings open, with a list of what Autopilot needs from it. You can start agents before any of this is done.

| Part | What it is |
| --- | --- |
| **Trust** | oIDE may run the project's own commands. |
| **Dependencies** | How a new worktree installs what it needs. With a lockfile this works by itself. Without one, enter a setup command. |
| **Checks** | Commands oIDE runs on an agent's work before you see it, such as your tests and lint. oIDE finds them in your project's scripts. **Add all** shows every command and asks you to accept them. |
| **How work lands** | By hand, as a pull request, or merged into main. If you said it in setup, one click uses that. |
| **Board** | Autopilot starts an agent for each card you approve on it. **Create a board…** makes one. |

When all five are done, the list says that the project is ready for Autopilot. **Open the board**, add cards, and switch **Autopilot** on
at the top. If something is still missing, the **Autopilot readiness** panel says what, and opens the place to fix it. See
[Autopilot](/guide/agents-and-permissions#autopilot-agents-for-the-cards-you-approve).

## Spawn your first agent

1. Click **Spawn agent**.
2. Write the goal, for example "Add a --verbose flag to the CLI and document it".
3. Keep the defaults: a new worktree from main, **Auto** mode, and the **Balanced** focus (Opus leads
   and routes subagents by task size).
4. Press **Spawn** (or Ctrl/Cmd+Enter).

A tile appears on the Wall. When the agent needs you, the tile turns amber and shows the request
inline: press **Y** to allow once, **D** to deny, or choose **Always in &lt;project&gt;**. When the
agent finishes, it submits its work for review; click **Review diff**, leave comments, and either
send them back to the agent or merge.

Next: [Using oIDE](/guide/using-oide).
