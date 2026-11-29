# ADR 0026: Agents can start other agents (one level, on request)

- Status: accepted
- Date: 2026-11-29
- Departs from: the build brief, where only the user starts agents (Spawn, a board card, an artifact's
  open view); ADR 0022, where only the user links agents to board cards

## Context
People asked for an agent, in particular an artifact agent of a kanban board, to hand work to other
agents: "start an agent for each ticket in To do". Until now only the user could start agents, so the
board agent could only describe the work, and the user had to copy every ticket into Spawn.

Starting agents is costly (plan usage, worktrees, the user's attention) and a prompt-injected agent
(SEC-26: artifact and card text is untrusted) must not be able to start a swarm, escape its project, or
gain a looser permission mode than the user gave it.

## Decision
- Two oIDE MCP tools, `agents_start` and `agents_list`, offered when Settings › Agents › "Agents can
  start agents" (`agents.agentsCanStartAgents`, on by default) is on and the agent was not itself started
  by an agent. Never to a retrieval agent. The contract tells the agent to start agents only when the
  user asks.
- A started agent is an ordinary oIDE agent: the user's own `claude` CLI, a new git worktree of the
  caller's project (from the default branch, or the caller's branch with `base: 'mine'`), queued
  behind Max running on the caller's Claude Code account (ADR 0024), asking the user for permissions,
  on the Wall, submitting for review. Main (`AgentStarterService`) decides every field; the agent
  gives only `goal`, `title?`, `mode?`, `model?`, `base?`, `card?`.
- Limits, all in main and checked on every call: the caller's own project only; at most
  `AGENT_START_LIMITS.live` (8) of its agents on the Wall at once; a mode no looser than the caller's
  current one (plan < default < acceptEdits < auto) and never Bypass; one level (the spec's
  `startedBy` is set, and an agent with `startedBy` cannot start agents). `agents.spawn` from the
  renderer refuses a spec with `startedBy`.
- `card: {boardId, cardId}` links the new agent to a card (the same `link_agent` operation a Start from
  a card makes), only on a board the caller may see (SEC-26), and for an artifact agent only its own
  board. `board_update` still refuses `link_agent` from agents.
- oIDE asks the user before every start, in every mode (Auto and Bypass included): the MCP server
  first lets main check every rule (`check`, so the user is never asked for a start main would refuse),
  then shows its own permission prompt ("<agent> wants to start a new agent": title, mode, base, card
  and the goal), and starts only on Allow. No "Always" is offered. The CLI pre-allows
  `mcp__oide__agents_start` so it neither asks a second time nor decides on its own in Auto or Bypass.
  `agents_list` is read-only and pre-allowed. Pending prompts deny on quit and when the agent goes.
- A passed check holds a slot of the live limit until the start or the answer, taken before the first
  await, so parallel calls (subagents of one agent) and open prompts cannot pass the limit together.
  The mode the user approved is a ceiling for the start.
- The prompt is withdrawn when the CLI drops the call (interrupt, pause, exit): a late Allow starts
  nothing. The Wall tile does not offer Allow for a start (it cannot show the whole goal); Focus and
  the artifact's Agent panel show labelled fields and the whole goal, and agent titles are cleaned to
  one plain line.
- The new agent gets what Spawn would preselect: the project's default model strategy (a model the
  agent names is pinned through Settings › Models › Model versions) and the techniques marked on by
  default.
- Focus shows "started by <agent>" in the header.

## Consequences
- The board agent can turn tickets into running agents, each linked to its card, while the user stays
  in control: the setting, one prompt per start, Max running and the live cap. Five tickets are five
  prompts; that is the price of never starting an agent the user did not see.
- No chains: a started agent that needs more help asks the user. Raising the depth later needs its
  own decision.
- Telemetry `agent_started_by_agent` (who asked, outcome including `denied`, mode, card) shows use,
  refusals and declines; no goal or title text is sent. The setting is in `TELEMETRY_SETTING_KEYS`.
