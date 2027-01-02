# The Vault's SSH keys and SSH agent

`git` and `ssh` log in with a key that stays in oIDE's memory: oIDE speaks the SSH agent protocol, and `ssh` asks it to
sign. Code: `apps/desktop/src/main/services/vault/ssh/`. Related: [vault](vault.md), [security](security.md).

**Each oIDE agent has an SSH agent of its own** (`agent-sockets.ts`), which offers the [Vault's keys](vault.md#entries) that this
agent may use, for the hosts of their entries. The protocol part (`agent.ts`) holds no grants: `AgentSockets` asks
[`VaultAccess`](vault.md#access) at every signature.

## What it needs

- **OpenSSH 8.9 or later as the client** (`ssh -V`; February 2022). It is the first that tells the agent which server a
  session goes to. Older ones, and other SSH programs that do not, can list keys but every signature is refused; `vault_ask`
  then says which version is needed (`old_openssh`). The server's version does not matter.
- **Linux and macOS**: a socket in a private folder (`0700`, the socket `0600`).
- **Windows**: a named pipe with a random name. Windows' own OpenSSH (`C:\Windows\System32\OpenSSH\ssh.exe`) opens one,
  going by its source, and must be 8.9 or later too. The `ssh` inside Git for Windows is another program and is not
  expected to: set git's `core.sshCommand` to `C:/Windows/System32/OpenSSH/ssh.exe`. **No login has been tried on Windows.** There
  the tests run `ssh-keygen` and `ssh-add` where Windows' OpenSSH is installed, and skip the login: `sshd` needs an administrator.

## Keys (`keys.ts`)

- `generateSshKey()`: a new Ed25519 key, and its private half as an OpenSSH key file for the Vault to keep.
- `readSshPrivateKey(text)`: a pasted key in OpenSSH's format or PEM (PKCS#8, PKCS#1, SEC1): Ed25519, ECDSA P-256, P-384
  and P-521, RSA of 2048 to 16384 bits. Lost or added line breaks are repaired. The two halves must belong together.
- `publicLine` is `<type> <base64> oide-vault`. The comment inside a pasted key is dropped.
- A refusal is an `SshKeyError` with a `code` (`not_a_key`, `public_key`, `has_passphrase`, `unsupported`,
  `rsa_too_small`, `damaged`) and a text for people. It never quotes the paste and has no `cause`: Node's own errors can.

## One for each agent (`agent-sockets.ts`)

`AgentSockets` makes the socket at the agent's first start, keeps it over a stop and a resume, and removes it on archive, on
removal and at quit. It is in a new folder of mode `0700` in the temp folder, or in `/tmp` where that path is too long for a
socket (103 bytes). On Windows it is a pipe.

- **The environment.** Claude Code, Antigravity and Codex get `SSH_AUTH_SOCK` and `GIT_SSH_COMMAND` through `LaunchContext.sshAgent`
  (`sshAgentEnv` in `packages/agent-core/src/args.ts`), not through `extraEnv`. The person's own `SSH_AUTH_SOCK` is never passed on.
- **A board's planning agent** has one too, but its CLI does not get the path: main uses it for [`vault_ssh`](#for-a-planning-agent-vault_ssh).
- **Who has none**: the orchestrator, reviewers, a board's triage agent and video export agents (`mayUseVaultSsh` in `@oide/protocol`, which also leaves planning agents out of the environment, checked by the
  supervisor, by `open` and again in the launch), and retrieval agents (`isRetrievalAgent`, from core). Research agents have one. Nobody while there is no Vault:
  an agent that started before it was made gets its socket at the next stop and resume.
- **`GIT_SSH_COMMAND`** is `ssh -o ControlMaster=no -o ControlPath=none`, so that a login is not shared with later commands. It is not
  set where git's config has `core.sshCommand`: that one is kept.
- **Which keys it lists**: those of entries the agent has access to or was allowed once, at that moment. A list opens no request:
  the agent asks first with [`vault_ask`](vault.md#asking-vault_list-and-vault_ask). Another agent's socket does not list them.
- **Each login** is checked again: the access, and that the server's host key is one [saved in the entry](#host-keys-host-keysts).
  A `once` is one login, so `git fetch` and then `git push` are two.
- **Logged** in the Vault's log: the host, and `result: { ok: true, signed: true }`, with the reason the agent gave in `vault_ask`. Whether the
  server then let it in is not known. A refused login is not logged.
- **Telemetry**: `vault_ssh_login`.

### Host keys (`host-keys.ts`)

An entry holds the keys of its servers (`hostKeys`, encrypted with the rest). They are **not looked up again at a login**: an agent runs as
the same OS user and could write its own server into `known_hosts` just before, and `StrictHostKeyChecking=accept-new` does so by itself.

1. After an entry is saved, oIDE reads the keys of its new hosts from `~/.ssh/known_hosts`, `known_hosts2` and the system's files. For a
   host that is not there it asks the server (`ssh-keyscan`, 15 seconds at most). `known` says which it was.
2. What could not be read then is read at `vault_ask`. The request shows the fingerprints (`hostKeys`), and a yes saves them. **A host without
   saved keys always opens a request**, also for an agent with access.
3. A host outside the entry can be allowed once. Its keys count for that login only and are not saved.

- **An unknown or changed host key is refused.** Saved keys are never replaced by themselves. After a server really changed its key, the
  person removes the host from the entry and adds it again.
- A key from `ssh-keyscan` is proved by nothing: the person compares the fingerprint with the one the host publishes.
- Saving them is logged (`host-keys-saved`) with the host and the fingerprints.
- `ssh` checks its own `known_hosts` too. For a host that is not there, the answer of `vault_ask` tells the agent about `accept-new`.
- Lines with `@cert-authority` are passed over, those with `@revoked` count.

### Ending a session (`processes.ts`)

`ssh` needs the agent only for the login, so closing the socket ends no session. oIDE therefore finds the `ssh` that a login is for
**before** it signs: among the processes under the agent's CLI, with this `SSH_AUTH_SOCK` (Linux), or started by main for this agent, the one connected to the socket,
found by its path (`ss` on Linux, `lsof` on macOS). Where that does not tell, all that could be it count. **When there is none, it does not sign**
(`no_process`), since it could not end it later.

Revoke, removing the entry, archive and lock stop signing at once, close the socket's connections (all of that agent's, also a login with another
key at that moment; it can be run again) and end those `ssh` with SIGKILL. `vault.revokeAccess` answers how many. On Linux an `ssh -f` that went to the background is found by the pipes
and sockets it kept.

### For a planning agent (`vault_ssh`)

A board's [planning agent](kanban-boards.md#plan-with-an-agent) has no shell, so main runs `ssh` for it: `VaultSshRuns` (`services/vault/ssh-run.ts`). `vault_ssh { entry, host, port?, user, command, reason }`
runs one command and answers with its exit code and the end of its output. Why it is not `Bash(ssh:*)`: [ADR 0068](../../adr/0068-the-vault.md), last amendment.

- **Nothing in it is an option.** `user` is letters, digits and `. _ + @ -`, `host` a full name or IPv4 address (`readHost`); neither may begin with `-` or hold a space. Checked before the person is asked. `ssh` is started
  without a shell, with `-l user -p port -- host command`, so the command is one argument and goes to the user's shell on the server as it is. The person's Claude sign-in in it is refused.
- **Fixed options** (`sshArgs`): `-F none` (no config file), `BatchMode`, public key only, only this entry's key (`IdentitiesOnly`), no terminal, no input, no forwarding, no `ControlMaster`, no `ProxyCommand`.
- **The server's key** must be one the person allowed for that host: a `known_hosts` file made for this one call has only those, `StrictHostKeyChecking=yes` and `UpdateHostKeys=no`. The person's own file is neither read nor changed.
  That file and the public key are in `<userData>/vault-ssh/`, deleted when `ssh` ends and at every start.
- **Asking** is `vault_ask`'s: for the key at the host, [10 minutes at most](vault.md#no-answer-yet), and a once is one login. A once that led to no login, because the server was away for example, is there for the next call.
- **The permission mode asks about the command**: the tool is not pre-allowed in the CLI, and "Always" is not offered (`suggestRule`). So in Manual the person is asked twice at first: for the command, then for the key.
  Focus, the tile, the Line and the orchestrator's [countdown](orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts) show `user@host:port` and the whole command with its line breaks (`serverCommandText`, `lib/serverCommand.ts`), never the one-line summary, which is cut and would hide a second line. Characters nobody sees are written out.
- **Signing**: `AgentSockets.socketFor` makes the agent's socket at the first use, also when the Vault was made after the agent started. `follow` names the process main started, so `maySign` knows it on every system, though
  it is not below the agent's CLI. It signs once for it, for that entry at that host.
- **It ends** as a command of [`vault_run`](vault.md#commands-with-a-secret-vault_run) does (both use `services/vault/children.ts`, with the same limits for time and output): on revoke, removal, lock, archive, quit, a dropped call and after 10 minutes, also while it still connects.
- **Refused**: any other agent, and the planner's subagents (`PLANNER_SUBAGENT_NO_VAULT`).
- **Logged and counted** as every login, with the agent, project, host and reason (that of the call the `ssh` was started for: `MainSsh`). The command is not in the Vault's log; it is in the agent's transcript.

Limits:

- **oIDE cannot enforce that a command only reads.** The contract says so; an account with few rights on the server makes sure.
- **Host aliases and jump hosts do not work**, since `~/.ssh/config` is not read.
- **What a command started on the server can go on there** after oIDE ended the `ssh`: without a terminal the server does not stop it.
- On Windows two calls of one agent at the same moment can be taken for each other in the log, if both servers have the same key.

### Limits

- **Not tried by hand on macOS or Windows.** The tests with a real `sshd` run on Linux and, in CI, on macOS. On Windows it needs an administrator.
- **The person's `~/.ssh/config`** still counts. `IdentityAgent` there takes another agent, and `IdentitiesOnly yes` leaves out keys that
  are not named by a file, so the Vault's key is not used. With a `ControlMaster` there, a plain `ssh` (not `git`) can
  share its login with later commands, also after a `once`; on Linux a revoke ends it.
- **An `ssh` in a container** or elsewhere that oIDE cannot see is refused.
- **A host reached only through a proxy or jump host** cannot be asked for its key: it must be in `known_hosts`.
- Only the usual `known_hosts` files are read, not those named in `~/.ssh/config`.
- **Several logins at the same moment** can be ended together, and are counted together, where the system does not say which is which.
- On macOS and Windows an `ssh -f` in the background is not found by a revoke.
- **An agent that started before the Vault was made** has no socket (a planning agent gets one when it needs it). `vault_ask` says so (`no_ssh_agent`): stop and resume it.

## The agent (`agent.ts`)

`startSshAgent({ keys, maySign, log, dir })` gives `path` (for `SSH_AUTH_SOCK`), `closeConnections()` and `close()`.

It answers two requests, **list** and **sign**. Adding, removing, locking and anything unknown get the protocol's failure.
It signs only when all of this holds, in this order:

1. The connection is bound to one session: `ssh` sent the server's host key, the session id, and the server's signature of
   it (`session-bind@openssh.com`), and that signature is right. A failed or second binding is final for the connection.
2. The connection is not forwarded.
3. The key is one the caller lists.
4. The data is exactly the SSH login request with that key, for that session and, where it names one, that host key.
5. `maySign(key, hostKey)` answers `true`, or a function that is told whether it was signed. It may wait. The server has proved that it holds `hostKey`.
6. The signature type is SHA-2 for RSA. SHA-1 is refused.

So `ssh-keygen -Y sign` and signed git commits do not work with these keys.

- **Host certificates**: `hostKey` is the plain key inside. Who signed the certificate is not checked.
- **Limits**: 64 KB per message, 32 connections. A malformed message closes its own connection only.
- **Logs** are fixed sentences: no key, user name, host or message content.
- `closeConnections()` also ends a login that waits for `maySign`; it gets no signature. It cannot end an SSH session that
  has already logged in: [`AgentSockets` does](#ending-a-session-processests).

## What it does not protect against

- **An `ssh -A` from a client older than 8.9**, or another program that forwards the socket: it does not say that the
  connection is forwarded, so a login from the far machine looks like a local one. `maySign` still gets the host key of
  the server it really goes to.
- **Other programs of the same OS user** can open the socket. Agents run as that user, so one can use another's socket if
  it finds the path. What it can do with it is a login at the entry's hosts, never read the key.

## Sources

RFC 9987 (the agent protocol), RFC 4252 section 7 (the login request), OpenSSH's `PROTOCOL.agent`, `PROTOCOL` (3.1),
`PROTOCOL.key` and `ssh-agent.c`. The tests log in to a real local `sshd` with every kind of key, and were also run once
with Electron's Node, whose cryptography is BoringSSL. `agent-sockets.test.ts` pushes with real `git` through a local `sshd`, tries a second
server, a second login after a `once`, and a revoke during a session, and `services/vault/ssh-run.test.ts` does the same for `vault_ssh`; they skip those, and say so, where `sshd` is missing.
Their `sshd` runs with `PerSourcePenalties no`: from 9.8 on it shuts an address out for a while after a few refused logins, and
the tests are refused on purpose, all from 127.0.0.1. How `lsof` names a Unix socket on macOS is from Apple's source (`dsock.c`): an
accepted connection has the path of the socket, the other end `->` and an address.
