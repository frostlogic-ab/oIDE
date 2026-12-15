## [2026-12-14] build | Artifact agents start on the Default for new agents account

Agents oIDE starts from an artifact (a new conversation in the Agent panel, Plan with an agent…, Export
video… and a design's retrieval) used to run on the CLI's own account whatever Settings › Claude Code ›
Accounts marked "Default for new agents": their spec had no `accountId`. `agentDefaults` in `core.ts` now
returns that account's id for Claude Code (`newAgentAccountId` in `packages/protocol/src/accounts.ts`: none for
the default account, a removed one, Codex, Antigravity or a custom-model lead), and the three services put it
on the spec. Autopilot, agent-starter and the reviewer keep choosing their own account. See
[claude-accounts](../pages/claude-accounts.md).
