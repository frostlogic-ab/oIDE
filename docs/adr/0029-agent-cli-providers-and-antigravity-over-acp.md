# ADR 0029: Agent CLI providers, and Antigravity over the Agent Client Protocol

- Status: accepted
- Date: 2026-11-30
- Departs from: the build brief's non-goal "Support for other agent CLIs (Codex, Gemini, etc.) … v1
  ships one driver"; extends ADR 0024 (Max running per account)

## Context
People pay for more than one coding-agent plan. Google's Antigravity plan comes with Google's own CLI,
`agy` (it replaced Gemini CLI for Google AI Pro and Ultra users in June 2026). The user asked for
oIDE to run Antigravity agents with every feature it offers Claude Code agents, and for Codex and
Cursor later, with Settings grouped per CLI.

`agy` has two ways to be driven by another program (checked on agy 1.5.20, 2026-11-30):
- `agy -p --output-format stream-json`: one prompt per run. It cannot hand permission prompts to
  another program: a tool call that needs approval is soft-denied (agy docs, CLI headless). oIDE's
  core feature, answering prompts on the Wall, would be lost.
- `agy acp`: an Agent Client Protocol server (JSON-RPC 2.0 over stdio, protocol version 1). The agent
  sends `session/request_permission` to the client, takes MCP servers per session in `session/new`,
  and offers `session/resume`, `session/load`, `session/cancel`, `session/set_mode` and
  `session/set_model`. Codex (through Zed's `codex-acp` adapter) and Cursor also speak ACP.

## Decision
- An agent has a **provider**: `AgentSpec.provider` / `AgentSummary.provider`, `claude` (unset, so
  data saved before this still parses) or `antigravity`. It is fixed for the agent's life.
- Antigravity agents run the user's own, unmodified `agy acp` through a generic ACP driver
  (`packages/agent-core/src/acp/`): `initialize`, `session/new` (or `session/resume` after a
  restart), `session/set_model`, `session/set_mode`, one `session/prompt` per message, and
  `session/cancel` for Stop. `session/update` notifications become oIDE's normalized events. Codex
  and Cursor can reuse the driver later with their own launch builder.
- oIDE's own MCP server is passed in `session/new` as an HTTP server whose `X-Oide-Secret` header
  holds the agent's secret. It goes over stdin, so it is never written to disk or put in the agent's
  env. agy names the tools `mcp_oide_<tool>`.
- agy's permission requests go through the same broker as Claude Code's MCP `permission_prompt`
  (`OideMcpServer.requestPermission`): the same pending list, exact-id answers, per-agent cap and
  deny-on-quit. oIDE's own read-only tools are allowed without a prompt. The project's (trusted
  only) and Settings' allow and deny rules are applied by oIDE, since agy cannot take them as flags.
- The oIDE contract and the system-prompt techniques are sent as
  `_meta.antigravity.systemPrompt.append` in `session/new` (agy advertises it; verified to apply).
- Max running applies per CLI account: each Claude Code account, and the one Antigravity sign-in,
  has its own slots. agy keeps its sign-in in the OS keyring, and a fresh `--app-data-dir` was still
  signed in, so oIDE supports one Antigravity sign-in.
- Antigravity agents work in a worktree only. agy edits files with its own tools, does not ask
  before workspace edits, and ignores the client's file-system capability, so oIDE cannot keep it
  from changing `.oide/` or `.claude/` the way SEC-12 does for Claude Code. In a worktree, every
  change is reviewed before it is merged.
- In an untrusted project, an Antigravity agent does not start when the worktree has
  `.agents/hooks.json` or `.agents/mcp_config.json`. agy runs workspace hooks and MCP servers by
  itself and has no flag to skip them, so this replaces SEC-02's `--setting-sources user`.
- Sign-in uses the vendor's own flow only: a terminal running the user's own `agy`, which signs in
  with Google on its first run. oIDE never calls ACP `authenticate` and never reads the keyring or
  `~/.gemini`.
- Settings are grouped: **Agent CLIs** (Claude Code, with its Models as a tab, and Antigravity),
  **Work**, **App**. The old route ids keep working (`models` opens Claude Code › Models).

## Consequences
- **Not available for Antigravity agents:** focus presets, routed and subagent-model strategies, custom models,
  Claude Code accounts and plan-usage meters (ACP reports no plan windows). agy's model slugs carry the
  thinking level (`gemini-3.8-flash-low`), so there is no separate effort control.
- **Rate limits:** quota exhaustion is detected from the error text (`RESOURCE_EXHAUSTED`, 429, quota). This is not
  verified: the recording session never hit a limit. oIDE never retries in a loop (rule 6).
- **Bypass:** it is agy's `--dangerously-skip-permissions`, a launch flag, so switching a running agent into
  or out of Bypass restarts its session (`session/resume`).
- **Tests:** they replay real agy recordings only (`tools/agy-fixtures`); no scenario is invented. An
  opt-in conformance test runs against the user's signed-in agy (`OIDE_REAL_AGY=1`).
- **(open) Google's terms:** whether Google's consumer-plan terms allow a companion app to drive `agy` for many
  sessions at once is unconfirmed (agy issue #2053 asks the same). This mirrors the build brief's open
  question for Anthropic.
