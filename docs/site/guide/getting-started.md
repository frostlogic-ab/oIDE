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

## Sign in to Claude Code

oIDE has no login screen. Signing in always happens in Anthropic's own flow, inside the CLI.

1. Open **Settings > Claude Code**. The status card shows whether oIDE found your `claude` binary,
   its path and version, and whether you are signed in.
2. If you are not signed in, click **Sign in**. oIDE opens a terminal running your `claude`; sign in
   there (or type `/login`). oIDE never sees the credentials.
3. If oIDE cannot find the CLI, set **CLI path** in the same section, then **Check again**.

### Codex and Antigravity (optional)

oIDE can also run Codex agents (OpenAI's `codex`) and Antigravity agents (Google's `agy`), each on your own
CLI and your own plan. Open **Settings > Codex** (or **Settings > Antigravity**): the status card shows whether
oIDE found the CLI and whether it is signed in. **Sign in** opens a terminal running your own `codex login` (or
`agy`); oIDE never sees the credentials. Once a CLI is found, Spawn shows an **Agent CLI** picker. Codex and
Antigravity agents always work in their own worktree, ask before commands through oIDE's usual prompts, and count toward
the same Max running: one limit for the whole computer, across every account and CLI.

## Open your first project

1. On the Wall, click the **+** in the Projects sidebar (or **Open folder**, **Clone repository** or
   **New repository** on the empty Wall). The **New project** dialog has three tabs:
   - **Open folder**: pick a git repository on your computer. A folder without git can be
     initialized right there (optionally committing its files as the first commit).
   - **Clone repository**: paste an https or ssh URL (or `owner/repo` for GitHub), or pick one of
     your GitHub repositories when the GitHub CLI (`gh`) is signed in. Choose where it goes; oIDE
     shows git's progress and you can cancel. Your own git sign-in is used (credential manager, SSH
     keys, `gh auth setup-git`); oIDE never asks for passwords.
   - **New repository**: a name and a location. oIDE runs `git init` on `main` and makes a first
     commit (with a README, or empty), so agents have a base to branch from. Git needs your name and
     email set (`git config --global user.name` / `user.email`).
2. For an opened, initialized or cloned project, oIDE asks whether you **trust** it (a repository you
   just created is trusted). Trust only repositories you know. Trust only repositories you know: an untrusted
   project cannot run its `.oide/setup` command, pre-approve tools through `.oide/permissions.json`,
   start project MCP servers or turn on extensions. You can change this later in
   **Settings > Projects**.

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
