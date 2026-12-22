# spannercg and Spanner Omni recordings

Real runs of `@google-cloud/spannercg` **0.1.19** and of the Spanner Omni image **2026.r4-lts.1**, recorded on
2026-12-22. Source for [ADR 0065](../../../adr/0065-oide-sets-up-and-runs-spannercg.md). Immutable: add a new folder for
a new version.

## How they were made

- A private `npm ci --ignore-scripts` install, started as `node <install>/dist/bin/codegraph.js <args>`; `$ spannercg …`
  in a file stands for that.
- Throwaway repos of four small TypeScript files, with `git worktree`s outside the main checkout, a throwaway home folder
  (`USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP`) and a cut-down environment.
- Spanner Omni in containers made for the recordings, each with its own name, volume and port.
- `serve --mcp` was driven by a small MCP client; every message is in the file. Tool descriptions and the end of the
  server instructions are left out, and the file says so there.
- `stdin: not a terminal` is how oIDE runs a command. One run used a terminal: `spanner-omni/terminal-index-interactive.txt`.

Each file starts with the CLI version, Node.js version, OS and date, and has the exit code, stdout, stderr and the files
written (contents of `.git` and the temp folder not listed).

**Replaced:** `<work>` is the recording folder, `<home>` the throwaway home, `<node>` the Node.js folder. **Left out:**
all timings and clock times (`<time>`), because section 3.4 of the Spanner Omni License Terms restricts publishing
benchmark results; repeated progress and log lines; npm's log path.

## What is where

| Folder | Holds |
| --- | --- |
| `commands/` | `--help` of each command, and failures with nothing configured or indexed |
| `install/` | `npm ci`, and Node.js 22.15.1 (too old) |
| `local-index/` | Only a local `.spannercg/`, no database: `index`, `sync`, `uninit`, `serve` in worktrees, the background daemon |
| `spanner-omni/` | Connected to Spanner Omni: `setup`, `index`, `sync`, `repos`, `drop-repo`, `serve` in worktrees with and without a git remote, the database stopped and restarted |
| `container/` | The image, how its port is reached, `docker stop` with a short and a long grace period |
| `linux/` | The main runs again on Linux, in a container |

## Not recorded

- **macOS**, and **Linux** outside a Docker Desktop container: no such machine at hand.
- **Podman**: not installed (`container/podman-version.txt`).
- **Cloud Spanner**: no project was used. `connect` is recorded only up to its missing-credentials error.
- **A computer without npm**, and `npm i -g`.
- **Memory, start and stop times**: see "Left out".
- **Large repos**: every repo here has four source files.
