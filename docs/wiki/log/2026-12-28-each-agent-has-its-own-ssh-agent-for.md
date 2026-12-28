## [2026-12-28] build | Each agent has its own SSH agent for keys in the Vault

`git` and `ssh` in Claude Code, Antigravity and Codex agents log in with the Vault's SSH keys and never get them. `AgentSockets`
(`services/vault/ssh/agent-sockets.ts`) makes one socket for each agent, passed on through `LaunchContext.sshAgent`; the orchestrator,
reviewers, planning and triage agents have none. A login is signed only for a server whose host key is saved in the entry (`host-keys.ts`;
[ADR 0068](../../adr/0068-the-vault.md), amendment). Revoke, archive and lock also end the `ssh` that logged in (`processes.ts`), and the
answer says how many; when oIDE cannot tell which `ssh` asks, it does not sign. Tested with real `git`, `ssh` and `sshd` on Linux. **Not
verified: macOS and Windows.** Telemetry: `vault_ssh_login`. Updated [vault-ssh](../pages/vault-ssh.md), [vault](../pages/vault.md),
[security](../pages/security.md) and [telemetry](../pages/telemetry.md).
