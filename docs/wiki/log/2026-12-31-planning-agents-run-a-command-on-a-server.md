## [2026-12-31] decision | Planning agents run a command on a server with vault_ssh

A board's planning agent has no shell, so it could not use the Vault's SSH keys. It now has `vault_ssh { entry, host, port?, user, command, reason }`: oIDE runs `ssh` itself
([ADR 0068](../../adr/0068-the-vault.md), last amendment of 2026-12-31; [vault-ssh](../pages/vault-ssh.md#for-a-planning-agent-vault_ssh)). Not `Bash(ssh:*)`, since options such as `ProxyCommand` run programs on this computer.

- `services/vault/ssh-run.ts` takes no option, reads no config file and gives `ssh` only the server keys the person allowed. `services/vault/children.ts` is what it shares with `vault_run`: the limits and the stopping.
- `AgentSockets` signs for the `ssh` that main started, by its process, for one entry at one host. The planner's CLI gets no socket.
- Access is asked as for a code agent. The tool is not pre-allowed, so the permission mode also decides on each command.
- Limits: oIDE cannot enforce that a command only reads; no host aliases or jump hosts; what a command started on the server can go on after a revoke.

Tried with a real `sshd` on Linux only. Updated [vault](../pages/vault.md), [mcp-server](../pages/mcp-server.md), [kanban-boards](../pages/kanban-boards.md), [security](../pages/security.md),
[screen-focus](../pages/screen-focus.md), [telemetry](../pages/telemetry.md) and the guide.

After review: the permission prompt in Focus and on the Wall shows `user@host:port` and the whole command (`lib/serverCommand.ts`) instead of the cut one-line summary, and each login is logged with the reason of its own call.
