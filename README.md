<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-wordmark.svg">
    <img alt="oIDE" src="docs/brand/logo-wordmark-light.svg" width="280">
  </picture>
</p>

# oIDE

**Mission Control for coding agents.** oIDE is an open-source desktop app (Electron + TypeScript +
React) that runs many coding agents in parallel, across many projects, in one window: Claude Code
agents, Google Antigravity agents (since 0.12) and OpenAI Codex agents.

Each agent is *your own, unmodified* CLI, launched as a child process in its own git worktree:
- **Claude Code**: the `claude` CLI, driven through its streaming JSON mode.
- **Antigravity**: Google's `agy` CLI, driven over the [Agent Client Protocol](https://agentclientprotocol.com/)
  (`agy acp`). Details and what differs from Claude Code agents: [docs/wiki/pages/antigravity.md](docs/wiki/pages/antigravity.md).
- **Codex**: OpenAI's `codex` CLI, driven over its own app-server protocol (`codex app-server`). Details and what
  differs: [docs/wiki/pages/codex.md](docs/wiki/pages/codex.md).

oIDE never sees your Claude, Google or OpenAI credentials and never calls Anthropic's, Google's or OpenAI's model APIs itself:
every model call goes through the CLI you installed and signed in to.

> oIDE is an independent project. It is not made, endorsed or supported by Anthropic, Google or OpenAI.
> "Claude" and "Claude Code" are trademarks of Anthropic. "Antigravity", "Gemini" and "Google" are
> trademarks of Google LLC. "Codex" and "OpenAI" are trademarks of OpenAI.

## What it does

- **Agents**: every agent on one line, from queued to landed, with one answer for all that ask the same. Or as
  tiles: status, context ring, live activity, diff counts, inline permission prompts (Y / Always / D) and
  replies. Press **N** to jump to the next agent that needs you.
- **Focus**: one agent's full transcript, its subagent tree with per-subagent transcripts, a pinned
  permission prompt, a composer with `/` commands, and an inspector (Plan, Changes, Subagents, Artifacts, Terminal).
- **Spawn**: goal + context chips, project, agent CLI (Claude Code, Antigravity or Codex), worktree, permission
  mode, model, focus presets for Claude Code (e.g. Balanced: Opus leads and routes subagents by task size),
  techniques, extension tools, up to six parallel attempts.
- **Source control and Review**: every agent works on its own `oide/<slug>` branch in a worktree.
  Review its diff, leave inline comments that go back to the agent, then open a PR or merge locally.
  oIDE warns when two worktrees touch the same file.
- **Files, Artifacts, Marketplace, Settings**: a Monaco file view with agent attribution, local
  design / doc / whiteboard artifacts agents can read and write, MCP-tool extensions with risk labels,
  and settings stored per install or shared per project in `.oide/`, grouped per agent CLI.
- **Plan limits**: Max running queues agents per CLI account (each Claude Code account, the
  Antigravity sign-in and the Codex sign-in have their own slots); a used-up Antigravity quota shows its reset
  time, and Codex's plan usage shows in Settings › Codex and the status bar.

## Privacy

Your code, prompts and paths stay on your computer. oIDE can send **anonymous usage analytics and
crash reports, opt-in only**: the first launch asks, both switches are off until you agree, and
Settings › Privacy turns them off at any time. Nothing sent contains code, prompts, file names or
paths, project or branch names, or Claude, Antigravity or Codex account information. `DO_NOT_TRACK=1` or `OIDE_TELEMETRY=0`
disables it; forks can point it at their own Umami or build without it. Details: [PRIVACY.md](PRIVACY.md).

## Requirements

- The [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) installed and signed in (`claude`).
- Optional, for Antigravity agents: Google's Antigravity CLI `agy` 1.5 or later installed and signed in.
  oIDE finds it on PATH or in the installer's folder, or set its path in Settings › Antigravity. To sign in,
  use Settings › Antigravity › Sign in: it opens a terminal running your own `agy`, which signs in with Google.
- Optional, for Codex agents: OpenAI's Codex CLI `codex` 0.172 or later installed and signed in. oIDE finds it on
  PATH or in the standalone installer's folder, or set its path in Settings › Codex. To sign in, use Settings ›
  Codex › Sign in: it opens a terminal running your own `codex login`.
- git 2.38+ (for `git merge-tree --write-tree`). Optional: GitHub CLI `gh` for pull requests.
- Windows 10/11, macOS 12+, or Linux (x64/arm64).

## Run in a web browser (Docker)

oIDE can also run on a server and be used from any browser, behind HTTP basic auth:

```sh
cp .env.example .env          # set OIDE_WEB_PASSWORD (or OIDE_WEB_AUTH=false to turn auth off)
docker compose up -d --build
```

Needs Docker Compose 2.17+. Open http://localhost:8080, sign in, then run `claude` once in an oIDE terminal to sign in to Claude
Code. The image ships the Claude Code CLI only, not `agy`. Settings, volumes and what web mode leaves out: [docs/wiki/pages/web-mode.md](docs/wiki/pages/web-mode.md).
Without Docker: `pnpm --filter @oide/desktop web` (loopback only, no login of its own).

## Develop

```sh
pnpm install
pnpm dev          # run the app with hot reload (own profile, "oIDE Dev", beside an installed oIDE)
pnpm test         # unit tests (tools/fake-claude and recorded agy sessions in tools/agy-fixtures, no login needed)
pnpm typecheck
pnpm lint
pnpm e2e          # Playwright end-to-end against the built app (hidden windows; OIDE_E2E_HEADED=1 shows them)
                  # Linux without a display works too: docs/wiki/pages/testing.md#linux-server-without-a-display
pnpm --filter @oide/desktop dist   # build installers for this OS
```

User guide and extension author guide: the docs site in [docs/site/](docs/site/) (`pnpm docs:dev`),
published at https://getoide.com/. Repo layout, conventions and hard rules: [CLAUDE.md](CLAUDE.md). Product documentation lives in the
wiki at [docs/wiki/index.md](docs/wiki/index.md); decisions in [docs/adr/](docs/adr/).

## Status

Stable from 1.0.0: breaking changes bump the major version. See [docs/wiki/pages/milestones.md](docs/wiki/pages/milestones.md).

## License

[MIT](LICENSE). Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) (`pnpm licenses:notices`).
Please follow the [Code of Conduct](CODE_OF_CONDUCT.md); changes are listed in [CHANGELOG.md](CHANGELOG.md).
