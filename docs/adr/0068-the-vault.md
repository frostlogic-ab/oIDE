# ADR 0068: The Vault

- Status: accepted (the storage, the log and the commands to open and lock it and for its entries are built; access, commands and SSH for agents too; web requests and the screens for requests follow)
- Date: 2026-12-27
- Departs from: the build brief, which keeps secrets only in the OS keychain through `safeStorage`

## Context
Agents need credentials: deploy keys, tokens, logins. `SecretStore` cannot keep them from agents. An agent runs as the
same OS user as oIDE, and on a server ([ADR 0025](0025-web-mode.md)) it can read both `oide.db` and the key file beside
it. Any key on that disk is a key the agent has.

## Decision
A separate, encrypted place, the Vault. Decided with the person on 2026-12-27:

- **After a restart it stays locked** until someone enters the passphrase, with no exception for single entries. Once
  open it stays open, with no time limit, until oIDE stops or someone locks it.
- **A forgotten passphrase** is replaced with a recovery code, shown once. Without both, the entries are lost.
- **An agent uses an entry only with a grant**: once, this session or always. Always for unattended agents is per project.
  Permission modes, Bypass included, do not matter, and the orchestrator cannot approve or read.
- **No agent can ask for a value.** oIDE uses it for the agent: SSH signing, web requests, then commands.
- **Every request and use is logged**, encrypted like the rest.
- Alerts on a phone come right after the Vault; model keys and MCP tokens move into it in a later step.

### Format (version 1)
Only `node:crypto`; no new dependency.

- **Vault key**: 32 random bytes. On disk only wrapped, twice, in the header row (`vault_header`, readable JSON).
- **Passphrase slot**: key from `scrypt` (N = 2^17, r = 8, p = 1, 16-byte salt) over the passphrase in Unicode NFC. The
  cost is stored beside it, so it can be raised for new passphrases while old ones still open.
- **Recovery slot**: key from HKDF-SHA256 with its own 16-byte salt. The code is 160 random bits, which cannot be guessed,
  so a slow function would add nothing. It is 32 characters in eight groups, from `2`-`9` and `A`-`Z` without `I` and `O`.
  Reading it ignores case, spaces and dashes.
- **Blob**: format (1 byte), nonce (12), tag (16), ciphertext; AES-256-GCM with a fresh random nonce for each write. The
  associated data is the JSON array `["oide-vault", 1, <table>, <row id>]`, so a blob opens only in its own row. The wrapped
  keys are blobs too, with the table `vault_header` and the slot's name (`passphrase`, `recovery`) as id.
- **Rows** (`vault_entries`, `vault_grants`, `vault_requests`, `vault_log`): a random id or a sequence number, and one blob. Kind, name, note,
  hosts, times, project and agent are inside it.
- **Log**: row n's blob holds its time, the event and `prev`, an HMAC-SHA256 (base64) over `<n-1>:` and the stored blob of row
  n-1. The first row's `prev` is the HMAC of `start`. The HMAC key comes from the vault key by HKDF-SHA256 (no salt, info
  `oide-vault log chain`). Number 0 is the head, a blob with the id `head`: number, hash and time of the newest row. With the
  head lost, the next row's `prev` is empty, which the check always reports.

### Checks against memory
Agents can also write to the database. While the Vault is open, a passphrase or code counts only if it unwraps the very key
that is in memory. Otherwise an agent could put a key wrapped with its own passphrase in the header and pass as the person.

### On a server, proof that it is the person
The web server has no login of its own, so a program on it, an agent included, can send commands as the page does.

- **HTTPS or localhost only.** Everything but the status is refused otherwise, before a passphrase is checked.
- **Once and This session** need a random proof, given to one browser tab for the passphrase. It ends after 12 hours, when the
  tab is gone or when the Vault locks. The tab id is no proof: the page chooses it.
- **Always** needs the passphrase each time, also on the desktop, where the other two are one click.

### Access apart from the permission prompts
The orchestrator, "Allow all" and Bypass can answer permission prompts, and a rule for them is in a project file. So requests for
an entry are their own (`VaultAccess`), with their own commands, which the orchestrator is refused. What lasts is encrypted in
`vault_grants`, open requests in `vault_requests`; once and This session are only in memory.

## Consequences
- A stolen disk or a copied database gives away that a Vault exists, how many rows it has and about how long each is.
- A weak passphrase can be guessed offline. The recovery code opens the Vault for anyone who also has the files.
- While it is open, someone who controls the OS account can read the key from oIDE's memory. Buffers with keys are
  overwritten after use; JavaScript strings (a passphrase, a value) cannot be.
- An older copy of a row, or of the whole database, can be put back and is not noticed. A row can be deleted. The log
  shows changed, moved and missing rows of its own, but not an older copy of all of it.
- Database backups keep the old wrapped keys: an old passphrase or code still opens an old backup, and a removed entry may
  still be in one.
- Unattended agents that need the Vault wait after each restart.

## Amendment (2026-12-28): the host keys of SSH servers are saved in the entry
An SSH key may sign only for a server whose host key belongs to one of the entry's hosts. The plan was to look that up in the person's
`known_hosts` at each login. But an agent runs as the same OS user: it can write its own server there just before it logs in, and
`StrictHostKeyChecking=accept-new` adds one by itself. So the keys are read once, when the entry is saved or first asked for, from
`known_hosts` or else from the server, and kept encrypted in the entry. Those that were not known when an agent asks are shown in the request.

- A server that changes its key is refused until the person removes the host from the entry and adds it again.
- An agent that changed `known_hosts` before the entry was saved is not noticed. The fingerprints are in the entry and in the log.

## Amendment (2026-12-28): after the security review
- **Changing entries on a server** needs the tab's proof, as an approval does. Without it a program there could change what the person thinks they approve.
- **A row of an entry or of access that is put back** no longer counts while oIDE runs, and revoked access and removed entries also not after a restart, as the log
  names them. The consequence above about an older copy holds for the whole Vault, and after a restart for an entry that was only changed.
Findings and what is left: [the review](../wiki/pages/vault-security-review.md).

## Amendment (2026-12-28): what oIDE keeps in the Vault for itself
The later step for model keys. MCP tokens follow the same way.

- **Only with the person's yes**, since agents on such a model then wait after each restart. Agents on the normal Claude Code sign-in do not.
- **A table of its own**, `vault_system`, and not a kind of entry: what agents can reach never looks there. The key's row id is `model:<id>` and not random, as oIDE must know while the Vault is locked which agents have to wait.
- **One transaction** for the whole move, as both stores are in one database. So there is no state between, and nothing to repair after a crash.
- **After the move `SecretStore` is not read for model keys any more**, not even as a fallback: else a program could plant one there.
- **Each write has a `rev`** in the blob and in the log, so an older copy of a key does not count.

## Amendment (2026-12-28): a Vault nobody can open can be removed
A program on a server can make the Vault before the person does, and a person can lose both the passphrase and the recovery code. Neither
leaves a proof of who asks. A terminal command that works only while oIDE is stopped was proposed for servers; the person chose **one behaviour
everywhere**: a button on the locked screen, with a typed word.

- **Only a locked Vault**, and first a copy of the whole database, so what was removed still opens with its passphrase or code. Without the copy nothing is removed.
- **On a server this is no proof**: a program there can lock the Vault and remove it. It learns nothing by that, and it could already delete the rows in the
  database, which left no copy.

## Amendment (2026-12-28): the tokens of MCP servers
As the model keys, with an offer of their own. What is different:

- **One entry per server** and not per value: everything of it is saved, bound to its address, and deleted together.
- **A token that a server renews while the Vault is locked is kept in memory only**, until the unlock. Written outside the Vault an agent could read it; dropped, the person would have to sign in after each lock. It is lost when oIDE
  stops first: then the old one is tried, and at worst the person signs in again.
- **An agent waits for the unlock before it starts, but does not stop for a missing token.** Without its model's key it cannot work at all, and could end up on another plan; without a server it has fewer tools.
- **The proxy answers 423, not 401**, while the Vault is locked, as the CLI answers a 401 with a sign-in of its own.
- **The secrets of extensions, the voice keys and the push key stay in `SecretStore`**: they are needed when nobody is there to unlock.

## Amendment (2026-12-31): research agents may use the Vault
Research agents were left out with the other agents that do one job for oIDE. But what they study can be on a server, or behind an API with a token.
One that had to run read-only checks on a server had no SSH agent and no way to ask, though the key was in the Vault. So this reverses their exclusion:

- **They get what code agents get**: `vault_list`, `vault_ask`, `vault_fetch`, `vault_run` and an SSH agent of their own. The four answers, the host key check, the
  rules for unattended agents and the log are the same. No permission mode answers a request.
- **One rule**, `mayUseVault` in `packages/protocol/src/vault.ts`, for the tools, the SSH agent and Give access. An agent with a purpose may not, unless the rule names it.
  Retrieval agents cannot be told from their spec, so main and the MCP server check them. Which agents get MCP servers is a rule of its own (`getsServers`).
- **Their contract** says, when there is a Vault, to run only commands that read on a server unless the person asks for more. **oIDE cannot enforce that.**
  An account with few rights on the server does.
- **Always for a whole project now also covers its research agents**, without a new question, also where it was given before this change.

Still without the Vault: the orchestrator, reviewers, a board's planning and triage agents, and video export and retrieval agents. (Planning agents: until the next amendment.)

## Amendment (2026-12-31): a board's planning agent may use the Vault, but not its SSH keys yet
A planner may have to read an API that needs a token, as a research agent may. So this reverses its exclusion too:

- **It gets `vault_list`, `vault_ask`, `vault_fetch` and `vault_run`**, pre-allowed since oIDE asks the person itself. The answers, the limits and the log are those of a code agent.
  The rest of what it may do is unchanged: no Bash, no edits, no web tools, no MCP servers, and only its own cards on the board.
- **With `vault_run` a planner can run a program on this computer for the first time.** The person reads the exact command each time, unless they gave lasting access for it.
- **Not its subagents.** They see all MCP tools of their session, so main refuses all four when one of them calls (`ToolUseOrigins`, as for `board_update`), also where there is access.
  A call that cannot be told apart from a subagent's is refused as well.
- **No SSH keys yet** (until the next amendment): it has no shell to run `ssh` in, so it gets no socket, and `vault_ask` for a key is refused at once, without asking the person.
- **Its contract** says, when there is a Vault, to use it only when the plan needs it, to change nothing at the service and to write no secret into a card. **oIDE cannot enforce the first two.**
- **Always for a whole project now also covers its planning agents**, also where it was given before this change.

Still without the Vault: the orchestrator, reviewers, a board's triage agent, and video export and retrieval agents.

## Amendment (2026-12-31): a planning agent runs a command on a server with `vault_ssh`
A planner may have to look at a server to plan. A code agent runs `ssh` in its shell and the Vault's SSH agent signs the login; a planner has no shell. So oIDE runs `ssh` for it:
`vault_ssh { entry, host, port?, user, command, reason }`, one command for each call.

- **Why not allow `Bash(ssh:*)`**: options of `ssh` such as `ProxyCommand` and `LocalCommand` run programs on this computer, so that rule is a general shell. For the same reason the tool
  has no field for an option, main refuses a user or host that could be read as one, and no config file is read. The command is one argument, and no shell of this computer sees it.
- **Only for planning agents.** Research and code agents have a shell. A planner's subagents are refused, as with the Vault's other tools.
- **The person allows the key at the host**, as for a code agent: a new server's key is shown with the request, and once is one login. `ssh` is given only the server keys that were allowed.
  It does not read or write the person's `known_hosts`.
- **Not pre-allowed in the CLI**, unlike the Vault's other tools. A yes in the Vault is for a key at a host, not for a command, so the permission mode decides on each command as it does on a code agent's
  `ssh`. "Always" is not offered: a rule can only name the tool, which would be every command on every server.
- **`AgentSockets` still signs, or refuses, every login.** It also accepts the `ssh` that main itself started, by its process, and only for the entry and host it was started for.
  The planner's CLI never gets the path of the socket.
- **oIDE cannot enforce that a command only reads.** The contract asks for it; an account with few rights on the server does it.
- **Left out**: `~/.ssh/config`, so host aliases and jump hosts do not work here. A `ProxyJump` in it would start a program the person did not see.
