# The Vault

An encrypted place in oIDE for credentials: tokens, logins, SSH keys and small files. Agents use an entry only with
[access](#access) the person gave, and never see its value where oIDE can use it for them. Decisions and the exact format:
[ADR 0068](../../adr/0068-the-vault.md). Related: [storage](storage.md), [security](security.md).

An agent sees the entries and asks with [tools of its own](#asking-vault_list-and-vault_ask), and uses one in [web requests](#web-requests-vault_fetch), in [commands](#commands-with-a-secret-vault_run) and for SSH logins. The person makes, unlocks, locks and recovers it on [its screen](screen-vault.md), sees and changes the entries there, gives and revokes access and reads [the log](#the-audit-log-storevaultlog-vaultlogts). Requests are answered [in Focus](screen-focus.md#the-vault-request).
An agent's own `git` and `ssh` log in with [SSH keys](#ssh-keys).

**It is on for everybody** since 2026-12-28, when [its security review](vault-security-review.md) passed on Linux. There is no switch for it: until someone makes a
vault its status is `none`, and agents have the environment and the tools they had before (`test/integration/vault.test.ts`). For the person:
[the guide](../../site/guide/screens/vault.md), and what it does and does not protect against in [the security model](../../site/guide/security-model.md#the-vault).

## Why not `SecretStore`

Agents run as the same OS user as oIDE. On a server they can read `oide.db` and the key file next to it, so anything
[`SecretStore`](storage.md#secrets-secretsts) encrypts is open to them. The Vault's key is made from a passphrase and is
never on disk unwrapped. The two share no code and no key. What oIDE itself needs can be moved from one to the other: [System entries](#system-entries).

## How it is encrypted

- A random 32-byte **vault key** encrypts every row with AES-256-GCM, a fresh nonce for each write.
- The header row holds that key twice, wrapped: with a key from the **passphrase** (`scrypt`, cost stored beside it) and with
  a key from the **recovery code** (HKDF; the code is 160 random bits).
- Each blob is bound to its table and row id. A changed blob, or one moved to another row, is refused as `damaged`.
- Besides the header, a row is an id or a number and one blob. Not even an entry's kind or time is readable.

Tables (migration 20): `vault_header`, `vault_entries`, `vault_grants`, `vault_log`; `vault_requests` (migration 22) and `vault_system` (migration 24). `vault_grants`
holds access that lasts, `vault_requests` the requests nobody has answered yet, `vault_system` [what oIDE keeps for itself](#system-entries). Only there the row id is not random.

## `VaultStore` (`packages/store/src/vault/`, `store.vault`)

| Call | What it does |
| --- | --- |
| `state()` | `none`, `locked` or `open`. Every new process starts `locked` (or `none`) |
| `create(passphrase)` | makes the Vault, leaves it open, returns `{ recoveryCode }`: the only time that code is given |
| `unlock(passphrase)`, `unlockWithCode(code)` | open it |
| `lock()` | overwrites the key buffer; an unlock still under way then fails. `store.close()` locks too |
| `setPassphrase(next)` | once after `unlockWithCode`; otherwise `needs_code`. The code stays valid |
| `replaceRecoveryCode(passphrase)` | needs it open; returns the new code, the old one stops working |
| `checkPassphrase(passphrase)` | true or false; needs it open |
| `listEntries()` | `{ entries, damaged }`: entries without their secret, and the ids of rows that cannot be read |
| `readEntry(id)` | one entry with its secret |
| `addEntry(input)`, `updateEntry(id, patch)`, `removeEntry(id)` | the kind cannot change; a new `secret` replaces the old one whole |
| `listGrants()`, `addGrant({ entry, holder })`, `removeGrant(id)` | access that lasts ([Access](#access)); `removeEntry` also removes its entry's |
| `listRequests()`, `addRequest(request)`, `removeRequest(id)` | `{ requests, damaged }`, open requests kept [over a restart](#no-answer-yet). `removeRequest` also works while locked |
| `hasSystem(id)`, `listSystem()`, `readSystem(id)`, `useSystem(id, agent?)`, `putSystem(id, { name, values })`, `removeSystem(id)`, `hasMoved(kind)`, `setMoved(kind)` | [system entries](#system-entries). Each change and use writes its own row in the log. `hasSystem`, `hasMoved` and `removeSystem` also work while locked |
| `change(work)` | runs such calls and `log.append` together, all or none. What they replace or remove is overwritten in the database file (`secure_delete`), and the write-ahead log is emptied; while another program reads the database, that waits for a later checkpoint |

- **Kinds**: `token` (`value`), `login` (`username`, `password`), `ssh-key` (`privateKey`, optional `publicKey`), `file`
  (`content`). Each has `name`, `note`, `hosts` and `commands`. A value is at most 64 KB as UTF-8.
- **While locked**, every read and write of entries throws `locked`.
- **Errors** are `VaultError` with a `code`. Their text names no name, note, host, value, passphrase or code, and they carry
  no `cause`.
- What needs a passphrase or code runs one at a time, since each try takes 128 MB and a few tenths of a second.
  The queue keeps no result of a command: a new recovery code would stay in memory after a lock.
- While the Vault is open, a passphrase or code must unwrap the same key that is in memory. An agent that writes its own
  wrapped key into the header does not pass.

**Left to the callers**: how strong a passphrase must be and the wait after wrong tries ([Commands](#commands)); that an entry
has at least one host or command and what those look like, and refusing Claude sign-ins ([Entries](#entries)).

## Commands

`VaultService` (`apps/desktop/src/main/services/vault/vault.ts`, `services.vault`) opens and closes `store.vault`;
[`VaultEntries`](#entries) uses it for the entries and [`VaultAccess`](#access) for who may use them; nothing else does. The handlers are in `handlers/vault.ts`, the schemas in `packages/protocol/src/vault.ts`.

| Command | Input | Answer |
| --- | --- | --- |
| `vault.status` | | `state`: `none`, `locked` or `unlocked` (with `unlockedSince`); `runningSince`, when oIDE started; `retryAt` while there is a wait; `refused: 'insecure'` when this page came over plain HTTP |
| `vault.create` | `passphrase` | `{ recoveryCode, status }`: the only time that code is given. The Vault is left unlocked |
| `vault.unlock` | `passphrase` | the status, with `agents: { carryOn, needAnswer }`: [what it did for the agents that waited](#after-an-unlock). While it is unlocked already, this only checks the passphrase |
| `vault.lock` | | the status. At once, for everyone; an unlock under way fails |
| `vault.remove` | `confirm`: `remove`, the word the person types | `{ status, copy }`, for [a Vault nobody can open](#removing-it). No passphrase; while it is unlocked `unlocked` |
| `vault.recover` | `code`, `passphrase` (the new one) | as `vault.unlock`. The code stays valid. When the new passphrase cannot be set, the Vault is locked again |
| `vault.replaceRecoveryCode` | `passphrase` | `{ recoveryCode }`, once. Needs the Vault unlocked |
| `vault.confirmTab` | `passphrase` | `{ proof, validUntil }`, for [this browser tab](#is-it-the-person). Needs the Vault unlocked; on the desktop `unavailable` |

- **Event** `vault.changed`: the new status, to every window and tab, after each change and when a wait begins. None is sent when
  a wait ends: `retryAt` says when. It never says `refused`: it goes to every tab, and each may have come another way, so a
  page keeps that from its own `vault.status`.
- **Locked at every start and at quit.** Once unlocked it stays so, with no time limit.
- **A new passphrase** has at least 12 characters, without spaces around it. One that is only checked has no such rule.
- **The wait.** The third wrong passphrase or code in a row starts a wait of 5 seconds, and each further one doubles it, up to
  5 minutes. During it even the right one is refused (`wait`). One count for all callers and commands, in memory; a right one
  or a restart ends it.
- **Error codes**: `unavailable` (`vault.confirmTab` on the desktop), `insecure` (plain HTTP), `wait`, `needs_proof` and `needs_passphrase` ([below](#is-it-the-person)), and those of `VaultError`: `wrong_passphrase`, `wrong_code`, `locked`, `none`,
  `unlocked` (only a locked Vault is removed), `exists`, `damaged`, `invalid`.
- **Logged**: `create`, `unlock`, `lock`, `recovery-code-used`, `recovery-code-replaced`, and `restarted` with the time oIDE
  started, written by the next unlock. Wrong tries are not logged. An unlock that cannot be logged leaves the Vault locked;
  a new recovery code is answered even if its row fails, since it is given only once.
- **The orchestrator** is refused all of them, and its feature file `vault.md` says so.
- **Telemetry**: `vault_created`, `vault_unlocked`, `vault_removed`, `vault_entry_added`, `vault_entry_managed`, `vault_system_moved`, `vault_request_decided`, `vault_access_given`, `vault_access_revoked`, `vault_ask_waited`, `vault_agent_told`, `vault_fetch_ended`, `vault_command_run` and `vault_ssh_login` ([telemetry](telemetry.md)).

More on what is protected: [security](security.md#the-vault). What was attacked, and what is left: [the security review](vault-security-review.md).

## Removing it

`vault.remove` is for a Vault nobody can open: a program on a server made it first, or both the passphrase and the recovery code are lost. It works the same
on the desktop and on a server ([ADR 0068](../../adr/0068-the-vault.md), amendment about removing). It asks for no passphrase, so the Vault must be locked.

- **First a copy**: `Database.backup('removed-vault')` writes the whole database to `backups/oide.db.removed-vault-<time>.bak`. When that fails, nothing is removed. oIDE never
  deletes these copies. The Vault in one opens with its own passphrase or code; to look in it, start oIDE on a data folder where that file is `oide.db`.
- **Then `VaultStore.removeAll`** empties every table named `vault_*`, overwriting the rows, and forgets log rows that waited for an unlock. A new Vault can be made at once.
- **Agents**: `VaultAsks` ends each call that waits with an error that says so, and an agent whose call was over gets one `vault-gone` message. `VaultAccess` forgets requests and access.
  One that waited for [its model's key](#where-a-models-key-is-securitymodel-keysts) stops with an error; one that waited for [the token of an MCP server](#where-an-mcp-servers-tokens-are-securitymcp-tokensts) starts without it.
- **The trace**: the Vault's log goes with it, so oIDE's own log has a line with the name of the copy.
- **What it does not prove**: on a server any program can lock the Vault and send this too: [the review](vault-security-review.md#known-limits), L11.
- A Vault whose header row is gone has the status `none`, so this does not reach it: `vault.create` then answers `damaged`.

## Is it the person?

`VaultPerson` (`services/vault/person.ts`, `services.vaultPerson`). Whatever only the person may do calls
`requirePerson(meta, level, passphrase?)` with the `InvokeMeta` of the command. It throws unless the person sent it:

| `level` | Desktop | Server |
| --- | --- | --- |
| `approve` (once, this session, changing entries) | passes | the tab's proof, or `needs_proof` |
| `always` (also Show and Copy) | the passphrase in the same command, or `needs_passphrase` | the same, each time; a proof is not enough |

- **Why.** On a server any program can load the page, take the session token and choose a tab id, so neither proves anything.
- **HTTPS.** On a server every command but `vault.status` is refused (`insecure`) for a page that came over plain HTTP,
  before anything is looked at: the passphrase is not checked and does not count as a try. What counts as secure:
  [web mode](web-mode.md#https-or-localhost-for-the-vault). A new handler goes through `secure(…)` in `handlers/vault.ts`; a test calls
  every `vault.*` command over plain HTTP.
- **The proof**: 32 random bytes, answered to `vault.confirmTab`. Main keeps it in memory per tab id and compares it in constant
  time. The page has it only in the memory of its web bridge (`lib/web/bridge.ts`), which sends it with that tab's later
  `vault.*` commands and `settings.saveCustomModel` (`x-oide-vault-proof`, `InvokeMeta.vaultProof`), so no command has a field for it.
- **Changing an entry** (`addEntry`, `makeSshKey`, `editEntry`, `replaceValue`, `replaceSshKey`, `removeEntry`) needs `approve`: `change(…)` in
  `handlers/vault.ts`. Otherwise a program could rename an entry before the person reads a request for it, put its own key in one, or make
  the Vault itself and wait for real keys. An edit with the passphrase needs no proof. While the Vault is not open the answer is why (`locked`).
- **It ends** after 12 hours, when the Vault locks, and when the tab is gone: 2 minutes without its event stream (`TAB_PROOF`).
  A phone that loses its network for less keeps it. A reload is a new tab.
- **The orchestrator's sender never passes**, whatever its settings.
- **Not `confirmNative`**: in web mode it asks every tab, and the first answer wins.

## Entries

`VaultEntries` (`services/vault/entries.ts`, `services.vaultEntries`) holds the rules, so no screen can go around them. All
need the Vault unlocked.

| Command | Input | Answer |
| --- | --- | --- |
| `vault.listEntries` | | `{ entries, damaged }`: by name, and the ids of entries that cannot be read, which can only be removed |
| `vault.readEntry` | `id` | the entry without its value |
| `vault.addEntry` | `name`, `note`, `hosts`, `commands`, `value` | the new entry |
| `vault.makeSshKey` | `name`, `note`, `hosts` | the new entry, with the public half (`publicKey`) of a new Ed25519 key |
| `vault.editEntry` | `id`, and what changes of `name`, `note`, `hosts`, `commands`; `passphrase` | the entry. `hosts` and `commands` are the whole new list |
| `vault.replaceValue` | `id`, `value` of the same kind | the entry. It keeps its id, and with it who has access |
| `vault.replaceSshKey` | `id` of an SSH key | the entry, with the public half of a new Ed25519 key |
| `vault.removeEntry` | `id` | `ok`. Access is to an id, and no other entry gets it, so all access ends. The log keeps its rows; the row itself is overwritten |
| `vault.reveal` | `id`, `how` (`show`, `copy`), `passphrase` | the value, the only answer that holds one |
| `vault.clearCopied` | `text`, which the window just copied | `{ clears }`: false on a server |

- **A value** is `{ kind, … }`: `token` (`token`, without spaces around it), `login` (`username`, `password`), `ssh-key`
  (`privateKey`), `file` (`content`). A login's user name counts as secret too. At most 64 KB each.
- **An entry in an answer**: `id`, `kind`, `name`, `note`, `hosts`, `commands`, `createdAt`, `updatedAt` and, for an SSH key,
  `publicKey` and `hostKeys` (`{ host, type, key, fingerprint, known }`, the [saved keys of its servers](vault-ssh.md#host-keys-host-keysts)).
- **Event** `vault.entryChanged`: `{ id }`, after each change. Read the entry again.
- **The passphrase** is needed (`requirePerson` at the level [`always`](#is-it-the-person)) for each `reveal`, and for an edit that adds a host or command, since agents that have access
  then get more (`needs_passphrase` without it). Every one that was not in the list counts, also a narrower command. Taking
  one away, a name, a note and a new value need none, but on a server [the tab's proof](#is-it-the-person). A wrong one counts for [the wait](#commands).
- **An SSH key** pasted in is read first ([vault-ssh](vault-ssh.md#keys-keysts)); its errors say what is wrong. One made by
  oIDE leaves main only through `reveal`, like every other value.
- **A copied value** is taken off the clipboard after a minute, and at quit, unless something else is there by then (`VaultClipboard`,
  `services/vault/clipboard.ts`). Main keeps a hash of it, not the text. On a server the clipboard is the browser's, so the page does it
  ([screen-vault](screen-vault.md#what-is-done-with-an-entry)) and does not send this command.
- **Logged**: `add`, `edit` with what changed (`name`, `note`, `hosts-added`, `hosts-removed`, `commands-added`,
  `commands-removed`), never the text; `replace`, `remove`, `show`, `copy`. What cannot be logged does not happen.
- **Error codes**: `needs_passphrase`, `no_place`, `invalid_host`, `invalid_command`, `wrong_kind`, `claude_sign_in`, and those of
  `VaultError` and `SshKeyError`. None quotes what was typed: a value may have been pasted in the wrong field.

### Where an entry may be used (`services/vault/places.ts`)

At least one host or command (`no_place`). SSH keys take hosts, files take commands, tokens and logins take either or both.

- **A host** is a full name (`github.com`), `localhost` or an IPv4 address, with a port if it is not the usual one: 22 for an
  SSH key, 443 for the rest. No wildcard, path, user name, URL or IPv6 address. It is saved in lower case and ASCII
  (`xn--…`), so a name with look-alike letters shows as what it is. `allowsHost(entry, 'name:port')` is true for exactly that
  host and port; a subdomain is another host.
- **A command** is a program and its first words (`npm publish`), without quotes, wildcards, variables or shell signs.
  `allowsCommand(entry, line)` compares whole words from the start, upper and lower case as they are. It is false for any line
  that could run a second command or send its output elsewhere (`;`, `&`, `|`, `<`, `>`, parentheses, backticks, a line break),
  also inside quotes. Whoever runs the command must still not use a shell.

### Claude sign-ins are refused

Hard rule 3: `claude_sign_in`, by the shape of the text, in every field of an entry, and in what an agent asks or has sent: its reason, command, address,
headers, body and where the credential goes, such as the user name (`refuseSignInFromAgent`), also while locked. Access, refresh and web session tokens
(`sk-ant-` with `oat`, `ort` or `sid`), also with a line break inside; and the sign-in as JSON, by a token field next to one
only Claude's has, even when the tokens in it look different. API keys (`sk-ant-api…`, `sk-ant-admin…`) can go in. It finds a
mistake, not someone who hides the text, for example as base64.

## System entries

What oIDE needs itself: the keys of custom models (`model-keys`), and the tokens and secret variables of MCP servers (`mcp-tokens`). In `SecretStore` an agent on a server can read them; here they need the passphrase. **Nothing is moved before the
person says so**, on [the Vault's screen](screen-vault.md#used-by-oide). Without a vault, or without that yes, everything is as before. Each kind has its own offer and is moved by itself. **The rest stays in `SecretStore`**: the secrets of extensions, the voice keys and the web server's push key. No one is there to unlock the Vault when those are needed.

- **Apart from the person's entries**: a table of their own (`vault_system`) and calls of their own. `VaultAccess`, `VaultAsks` and the tools know only `vault_entries`, so no agent sees one in `vault_list`,
  can ask for it or be given access. The orchestrator is refused these commands too.
- **The row id says what it is for** (`model:<id of the custom model>`, `mcp:<id of the server>`). So oIDE knows while the Vault is locked that a model has a key or a server a token, and that agents must wait. The name, the values and what they are bound to are in the blob.
- **An older copy that is put back** does not count, also after a restart: each write has a new `rev`, in the blob and in the log, and the two must agree. Else the entry is `damaged`.

### The move (`services/vault/move.ts`)

`moveIntoVault(store, secrets, source)`: write into the Vault, read back and compare, delete from `SecretStore`, and note that this kind has moved (the row `moved:model-keys`).
Both are tables of `oide.db`, so it is **one transaction**: whenever oIDE stops, every key is still where it was, or every key is in the Vault. A key that cannot be read or does not
come back the same stops it, and nothing is moved.

- **From then on new keys go to the Vault**, and what is still or again in `SecretStore` is not used. The screen offers to move it.
- **An entry the Vault has already** stays, and only the copy outside goes. A damaged one is written again.
- **Old copies**: the deleted rows are overwritten in the database, but database backups made before may still hold them, and on a server their key file is beside them. The offer says so. A new key from the provider is the only cure.
- **Another kind** is a `VaultSystemSource`: what it owns, what is still outside, and how to remove one. Add it to `VaultSystemKind` and to `VaultSystem` in `core.ts`.

### Where a model's key is (`security/model-keys.ts`)

`ModelKeys` is the only code that knows; `test/model-keys-one-place.test.ts` fails when another file reads one. It saves, reads and deletes in the right place, and gives a key out only
for [what it was entered for](security.md#secrets-and-mcp), wherever it is.

- **While the Vault is locked** a model with a moved key still counts as having one (`hasKey`). Its key can be removed, but not read, replaced or tested, and a new one cannot be saved (`locked`).
- **Removed while locked**: the row is replaced by a note, `removed:model:<id>` with the time, not encrypted. The next unlock, also after a restart, writes the removal into the log and deletes the note. Without it the log
  would still know the key, which would then count as damaged.
- **When [the whole Vault is removed](#removing-it)** the keys in it go too: `hasKey` turns false, and new keys go to `SecretStore` again. The dialog says so.
- **On a server**, `settings.saveCustomModel` with a key that goes to the Vault needs HTTPS and [the tab's proof](#is-it-the-person), as adding an entry does.
- **An agent whose model key is in the locked Vault waits in the queue**: `queued` with `vaultWait: { locked, modelKey }`. It takes no slot, and agents behind it start. It counts as waiting for the locked Vault
  wherever that is counted (Needs you, the status bar, alerts), and starts after the unlock when a slot is free. Agents on the normal Claude Code sign-in need nothing from the Vault. When the key is deleted meanwhile, the agent stops with an error that says to enter it again, and does not start without one. How: [supervisor](agent-supervisor.md#lifecycle-and-queue).
- **A running agent keeps its key** in its environment when the Vault is locked. It needs the Vault again only when its process starts anew.

### Where an MCP server's tokens are (`security/mcp-tokens.ts`)

`McpTokens` is the only code that knows, held to it by the same test. `packages/extension-host` reads and writes through its own `SecretStore` interface and does not import the Vault: `hostSecretAdapter`
(`services/extensions.ts`) gives the keys of MCP servers (`custom/…`) to `McpTokens` and those of extensions to `SecretStore`. For the servers themselves: [marketplace](marketplace.md#add-custom-custom-toolsts-import-scants-oauthts).

- **One entry per server**, with everything it needs: OAuth tokens, the registered client, what the server said about its sign-in, a header token, the address all that is for (SEC-09), and secret variables. So signing out or removing the server deletes one row.
- **Refreshed tokens go back to the same entry.** While the Vault is locked nothing outside may hold them, and a server often gives a new refresh token only once. So what a server gives (`/oauth/…`, `/origin`) is **kept in
  memory** and written at the unlock, before anything reads the old one. **If oIDE stops before that unlock, the new token is lost.** The Vault then still has the old one: where the server takes a refresh token more than once nothing
  is noticed, else the person has to sign in again. If the write fails at the unlock, the token stays in memory, is used from there and is written at the next read.
- **It remembers what the Vault had** while oIDE runs (`entries`, `moved`; noted at the start, at each lock and at each use). While the Vault is locked any program can delete the rows that say so, and a refresh under way must not write to `SecretStore` then.
  A refresh that began with an entry of a Vault that was removed meanwhile saves nothing.
- **What the person types is never kept that way**: `locked`, and they enter it again after the unlock.
- **Only a sign-in, a header token or a variable begins an entry.** A refresh that ends after the server or its token was removed brings nothing back.
- **While it is locked** `get` throws `SecretsLockedError`, whose message names the server and the Vault. The [proxy](marketplace.md#loopback-proxy) answers `423` with it, so an agent that runs gets an error it can pass on. It is not
  `401`: the CLI would then try to sign in to the server itself. After the unlock the next request works.
- **An agent that gets such a server waits in the queue**, as with a model's key: `queued` with `vaultWait: { locked, mcpTokens }`, without a slot. Only when the server serves its project and gets a token or variable from oIDE (`usesStoredSecret`).
  Reviewers, planners and the orchestrator get no servers, so they never wait for one. When the server, its token or the whole Vault is gone, the agent starts without it, unlike with a model's key: it can work without.
- **Damaged**: it reads as "nothing there", so agents start and the server refuses them until the person signs in again. The Vault's screen shows it.
- **Its use is logged** once per agent that starts with the server, not per request through the proxy.
- **On a server**, a sign-in, a header token, a save with variables and an import with secrets (`custom.authorize`, `setHeaderToken`, `save`, `importSelected`) need HTTPS and [the tab's proof](#is-it-the-person) once tokens go to the Vault. The orchestrator is refused. `authorize` and `setHeaderToken` also carry the address the person saw, and refuse when the server has another one by now.
- **Signing out**: there is no command for it on the server itself. **Remove…** on the Vault's screen signs out and keeps the server; removing the server in the Marketplace deletes the entry too, also while the Vault is locked.

| Command | Input | Answer |
| --- | --- | --- |
| `vault.listSystem` | | `{ entries, damaged, movable }`: what is here, what cannot be read, and what could be moved, by name. Never a value |
| `vault.moveIn` | `kind` | `{ moved }`, how many. Needs the tab's proof on a server |
| `vault.removeSystem` | `id` | the key or token is gone, the log stays. Needs the tab's proof on a server |
| `settings.modelKeys` | | `{ place, inVault }`: where the next key goes, and the ids of the models whose key is in the Vault. Works while it is locked |
| `custom.tokens` | | the same for MCP servers |

**Event** `vault.systemChanged`: `{}`, after any of this changed.

Tests: `security/model-keys.test.ts`, `security/mcp-tokens.test.ts`, `services/vault/move.test.ts` (stopped at each step; a lock during a token refresh), `test/integration/vault-model-keys.test.ts` and `vault-mcp-tokens.test.ts` (agents that wait and start, the proxy), `test/security/vault.test.ts` parts 11 and 12.

## Access

`VaultAccess` (`services/vault/access.ts`, `services.vaultAccess`) decides who may use an entry. It shares nothing with the
permission prompts: the broker in `packages/mcp-server` does not know its requests, "Allow all", Bypass and the orchestrator cannot
answer them, and nothing is written to `.oide/permissions.json`.

| `how` | Lets in | Kept | Ends |
| --- | --- | --- | --- |
| `once` | that agent, at that host, for that exact web request or in that exact command | in memory | with that one use, on archive, restart or revoke |
| `session` | that agent | in memory | when the agent is archived or removed, on restart or revoke. A lock does not end it |
| `always`, an agent | that agent, also one Autopilot or a schedule started | encrypted (`vault_grants`) | on revoke, or when the agent is deleted. Not on archive |
| `always`, a project | all agents of the project. Unattended ones only with its mark `unattended`, off by default | encrypted | on revoke, or when the project is removed |

- **Unattended** is an agent that Autopilot or a schedule started, a board's triage agent, and every agent started by such a one
  or reviewing its work, however far back. Also one whose starter cannot be found any more. It is read from the agent's spec.
- **Only for the entry's hosts and commands** ([rules](#where-an-entry-may-be-used-servicesvaultplacests)). Any other use asks
  also with access (`outside`), and `session` and `always` are refused as the answer (`once_only`). The entry as it is at the answer counts.
- **An SSH key at a host whose keys the entry does not have** asks also with access, so the person sees the fingerprints once.
- **While locked** nothing is granted: every call fails with `locked`. Requests, session and always access are there again after the unlock, and open requests that access covers are then allowed.
- **Access put back in the database** by another program after it was revoked, or after its entry was removed, lets nobody in and is under `damaged`: while oIDE runs
  `VaultStore` knows the blobs it replaced or removed, and after a restart the log says which access ended and which entries were removed (`seen()`). Such an entry is under `damaged` too.
- **Removing an entry** ends all access to it. A project removed while the Vault is locked leaves its rows, which then let nobody in.

### Asking (`vault_list` and `vault_ask`)

Two tools of [oIDE's MCP server](mcp-server.md); a third, [`vault_fetch`](#web-requests-vault_fetch), asks and uses in one call, and all below holds for it too. `VaultAsks` (`services/vault/ask.ts`) is main's side; texts and input are in `packages/mcp-server/src/vault.ts`.

- **`vault_list`**: id, name, note, kind, hosts and commands of each entry. While locked it says only that the Vault is locked.
- **`vault_ask { entry, host | command, reason }`**: `entry` is a name (upper or lower case) or an id; a name that two entries share needs the id. It
  waits for the person and says whether the agent may use the entry, for how long and how. **No answer holds a value.** With access given
  before, it answers at once. It uses nothing: an allowed `once` is there for the use that follows.
- **Offered to** code agents, the agents of an artifact, [research agents](research.md#the-launch-and-its-rules) and a board's [planning agent](kanban-boards.md#plan-with-an-agent), locked or not.
  The rule is `mayUseVault` (`packages/protocol/src/vault.ts`), also for Give access. `mayUseVaultSsh`, for the [SSH agent](vault-ssh.md#one-for-each-agent-agent-socketsts), leaves out planning agents, for which main runs `ssh`.
- **Not a planning agent's subagents.** They see its MCP tools, so `noVaultForPlannerSubagents` (`services/vault/planner.ts`) refuses all five tools, before anything is looked up, when
  `ToolUseOrigins.fromSubagent` says a subagent called or cannot tell. The MCP server hands main the call's tool use id for that (`VaultCall`).
- **Not a research agent's subagents** either, by the same function: some of them [read web pages](security.md#web-pages-in-a-research), which can hold orders for an agent. Here only a call that
  `ToolUseOrigins.originOf` knows to be the lead's goes through; one without a tool use id is refused as well.
- **A planning agent and an SSH key**: it has no shell, so it alone is offered [`vault_ssh`](vault-ssh.md#for-a-planning-agent-vault_ssh), which asks and runs one command on a server. `vault_ask` for a key works too, and then tells it to call that.
- **Not offered, and refused when called**: the orchestrator, reviewers, a board's triage agent, and video export and retrieval agents.
  A retrieval agent's spec does not tell what it is, so the MCP server and `AgentSockets` ask main (`isRetrievalAgent`). To nobody while there is no Vault. An agent that started
  before the Vault was made sees the tools when its CLI asks for the list again.
- **No permission prompt**, but for `vault_ssh`. The others are pre-allowed in every CLI, and `vault_ask` waits for the person in every mode, Auto and Bypass too.
- **Who asks**: the agent whose endpoint was called. Project, card or schedule and starter come from its spec. What the agent
  writes about that is ignored.
- **A call waits 10 minutes at most** (`VAULT_ANSWER_WAIT_MS`), also for a locked Vault: [No answer yet](#no-answer-yet).
- **While a call waits** the agent is `needs-permission`, with `vaultWait` in its summary: `since`, `locked`, and `requestId` once there is a request.
  It is the oldest one when several wait; at most 5 do. What the person is told: [Telling the person](#telling-the-person).
- **While locked** nothing can be looked up, so the call waits for the unlock and asks then. A call that is over before that leaves no request.
- **For an SSH key** it first checks that `git` and `ssh` could use it (`old_openssh`, `no_ssh_agent`) and reads the server's key where the entry has none
  (`no_host_key`), so nobody is asked in vain. That takes seconds at most; until then there is no request and no `vaultWait`, and a call dropped meanwhile leaves none. After a yes: "git and ssh to that host now just work".
- **A dropped call** (the CLI gave up, the agent was stopped) stops waiting. Its request stays open. The agent hears the answer as after 10 minutes, unless the person stopped it.
- After a no: "`<name>` was denied. Do not ask for the same thing again. Carry on without it, or say what is blocked."

### Telling the person

`VaultWaitNotices` (`services/vault/wait-notices.ts`, used by `AgentsService`) says which waits are news. Each is a toast and a desktop notification:

- **One for a locked Vault**, however many agents wait: "Vault locked", "3 agents wait until you unlock it." The next one comes only after it was unlocked and locked again. After a restart it waits
  for `vaultRestored()`, so all that still wait are in one.
- **One for each new request**: "*agent* waits for the Vault", "It asks to use an entry of the Vault." The same request again, or its call ending without an answer, is no news.
  A summary names only one of its agent's requests, so a told one is remembered until it is over (`VaultAccess.isOpen`, asked only while the Vault is open), not until the summary names another.
- **They never name the entry**: a notification stays on the desktop and in its history.
- Settings › Agents › Notifications › Needs permission switches both off. Do not disturb keeps them off the desktop; the toast still shows.
- The orchestrator hears of a locked Vault once, as `vault-locked` ([what it hears](orchestrator.md#what-the-orchestrator-hears-mainservicesorchestrator-heardts)). It may say so and open the screen. It cannot unlock or answer.

### On your phone

On a server the person also gets alerts through [push notifications](web-mode.md#notifications), so that a Vault locked by a reboot at night does not wait for the morning.
`VaultPush` (`services/vault/push.ts`) decides when, `PushService` (`server/push.ts`) sends. `server/index.ts` puts it on `AgentsService.followVaultWaits`; the desktop app has none.
It has a `VaultWaitNotices` of its own, so Settings › Agents › Notifications does not touch it.

| Alert | When | A tap opens |
| --- | --- | --- |
| "The vault is locked", "oIDE restarted. …" | once at a start that finds a locked Vault, when no agent waits yet | the unlock dialog |
| "The vault is locked", "3 agents wait until you unlock it." | once, with the first agent that waits; at a start where some wait already it is the only one | the unlock dialog |
| "An agent asks for access" | a minute after a new request, one for all that came in that minute ("3 agents ask for access") | the request in Focus, the newest one when several are open |

- **What it says** is a fixed list (`PUSH_MESSAGES`) and a number of agents: never the entry, the agent, the project, the reason or the command. It passes through another company's service and shows on a locked
  phone. `PushSender` takes only a kind and a number, and the notification does not know which agent it is about: the window looks that up after the tap (`renderer/src/lib/web/push.ts`).
- **A tap only opens.** Nothing can be allowed or unlocked from the notification. When the request was answered or the Vault unlocked meanwhile, it opens the Vault screen.
- **A page that is open already** gets the tap, and may be old. So it always asks the server first, and waits when there is no network yet. After a restart the server no longer knows that page:
  it then offers a reload (`components/PushReload.tsx`) that leads to what was tapped. It does not reload by itself, since text in it would be lost.
- **The minute** (`REQUESTS_TOGETHER_MS`) also means that a request answered within it is never an alert. A lock within it drops the request: the locked Vault is told instead.
- **Off**: Settings › Notifications › Vault alerts, for each device, on when the device is turned on. During Do not disturb nothing is sent, nor later. No Vault, no alerts.
- **It goes away** when the Vault is unlocked, or the last request it was about is answered (`VaultAccess.onClosed`, not the agent's summary, which names only one of its requests; `PushService.clear`, a message the service worker shows nothing for).

What a phone does not allow:

- **iPhone, iPad and Safari on a Mac** end the push subscription of a site whose messages show nothing ([WebKit](https://webkit.org/blog/12945/meet-web-push/)), so oIDE sends them none of those. There an alert stays until the person
  taps or dismisses it, or opens oIDE on that device: an open page takes away what is over (`connectPushAlerts`).
- **Android and other browsers** allow it now and then: a browser that finds there were too many may show a notification of its own instead. oIDE sends at most one for each alert.
- **During Do not disturb** the alert is not taken away either, because of that. Opening oIDE on the phone does it.
- **A phone that is off** for more than an hour gets no alert at all. One that comes back sooner gets only the newest of its kind, and none that is over (on an iPhone it may still get that one).
- Nothing says whether an alert was seen.

Where it shows until then: [the Line](screen-wall.md#what-clears-the-most), [the status bar](desktop-shell.md) and [the Vault screen](screen-vault.md#who-waits).

### No answer yet

After 10 minutes `vault_ask`, or a `vault_fetch` or `vault_run` that waits for the person, returns: there is no answer yet (or: the Vault is still locked), carry on with other work, or end the turn and say what
is blocked. This holds for every agent. The words are `VAULT_WORDS` (`packages/protocol/src/vault.ts`), shared by the tool's answers and the later messages.

- **The request stays open**, and the log gets `no-answer` with `stillOpen`, once per request. For a locked Vault the row has no entry, since what the agent called it was not looked up.
- **`vaultWait` stays**, now with `noAnswer`, also after the turn ended. It says nothing about the status and holds no running slot. The transcript gets a `vault-no-answer` line.
- **Asking the same again** waits another 10 minutes for the same request.
- **The later answer is one message** to the agent, an [oIDE notice](agent-supervisor.md): `vault-allowed`, `vault-denied`, `vault-gone` (the entry was removed, or without a name [the whole Vault](#removing-it)) or
  `vault-unlocked` ("Ask again for what you need and carry on"). It goes through `AgentsService.send`, so an agent whose turn ended is queued under
  Max running. At a permission prompt it goes out once that is answered. A call that still waits gets the answer itself, and then there is no message.
- **Not woken** (`AgentsService.sendVaultNotice` answers why): `budget` (its card is over budget), `stopped` (by the person), `limit` (its plan limit) or `blocked` (`send` refused).
  The agent has `vaultWait.notWoken`, and `vault.listRequests` keeps the answered request with `untold: { decision, why }`. The message goes out when that has changed.
  Until then the answer is in memory only: after a restart such an agent is told to ask again.
- **Archived or removed**: its requests are closed, and it gets no message.

#### After an unlock

Calls that still wait ask now. Of the agents whose call was over, one whose request is covered by always access goes on, one whose request is still open waits on, and one
that waited only for the unlock is told to ask again (or that it can use the entry, when it has access). Each gets one message at most: with several things to say it is `vault-unlocked`.

`agents` counts each agent once. `needAnswer`: it has an open request, or was told to ask again for something it has no access to. `carryOn`: every other
agent that goes on. An agent that could not be woken is in neither.

#### After a restart

The Vault is locked at every start. Requests made while it was unlocked are encrypted in `vault_requests` and open again after the unlock. What was asked while it was locked was only in
memory: that agent is told to ask again. The supervisor keeps `vaultWait` for both, with `noAnswer`, since the call ended with the last run.

A call that still waits when oIDE quits ends then (`VaultAsks.dispose`), just before the agents are stopped, and leaves its `vaultWait` in the saved summary. Later it could not be told
from a call of an agent the person stopped, which waits for nothing any more, before or after a restart. After a crash the summary still has the wait of the call itself.

**For a tool that uses an entry**, as `vault_fetch` and `vault_run`: wait with `VaultAsks.ask`, and call `VaultAccess.request` after its yes. A tool that waits on `onClosed` by itself is not known as a
waiting call, so the agent would get a message as well.

### Web requests (`vault_fetch`)

oIDE sends one web request with a token or a login added, and gives the agent the answer. `VaultFetches` (`services/vault/fetch.ts`) sends it;
`redact.ts` removes the value.

- **Input**: `entry`, `method` (default GET; not TRACE or CONNECT), `url`, `headers`, `body` (text), `reason`, and `credential`, how it goes in:

  | `as` | Where | For |
  | --- | --- | --- |
  | `bearer` (default for a token) | `Authorization: Bearer` | tokens |
  | `header`, with `header` | that header, the token alone. `Authorization` is possible, the forbidden ones below are not | tokens |
  | `basic` (default for a login) | `Authorization: Basic`; for a token with the `username` the agent gives | both |
  | `form`, with `secretAt` and `usernameAt` | those fields of a form body | both |
  | `json`, with `secretAt` and `usernameAt` | those places of a JSON body, as JSON Pointers (`/auth/token`) | both |

  Never in the address: addresses are shown and logged. Files and SSH keys cannot be used (`wrong_kind`).
- **Refused before anyone is asked**: a user name in the URL; anything but plain ASCII in it (a host with look-alike letters must be
  written as `xn--…`); plain HTTP, but to `localhost` or `127.0.0.1` when the entry names that host and port (`localhost:3000`; port 80 is `localhost:80`);
  the headers `Host`, `Authorization`, `Cookie`, `Accept-Encoding` and those for proxies, the connection and the length; headers that tell a server
  another method or address than the person saw (`X-HTTP-Method-Override`, `X-Original-URL`); a line break in a header.
- **The request** the person sees has the method and the full URL. The agent's body and headers are not shown, and the card says so. A `once` is for exactly that method and URL; a
  `once` from `vault_ask` for the host is for any one request there.
- **Another host or port than the entry's**, also a look-alike one, always asks (`outside`) and can only be allowed once. Before the
  value is read the sender checks again: the entry's host, or a `once` for this host.
- **The connection** goes to the name that was checked, with normal certificate checks, through no proxy, also when the environment sets one. Redirects are not
  followed: the agent gets the answer with its `Location`.
- **Limits** (`VAULT_FETCH_LIMITS`): 60 seconds, 1 MB each way.
- **The answer**: status, headers and body. The value is replaced by `[secret removed]`: as it is, in Base64 (also inside something longer, as the Basic pair, and wrapped over lines),
  URL-encoded, and escaped in JSON or HTML. A login's user name is not removed. `Set-Cookie` is left out, and the answer says so. A body that is not text (by its type, its
  encoding or its bytes; also a compressed one) or is too large comes back as type and size only. A service that writes the value in another way, such as reversed or as a hash, gets it through. The search
  is linear in the size of the answer: it runs in main, where neither the time limit nor a revoke could stop it.
- **Ended early** by a revoke, removing the entry, archiving or removing the agent, a lock, a dropped call or the time limit. The service may have got the request all the same, and the agent is told that.
- **Logged**: the use with method, host, path without the query, and the result: the status, or `stopped` with why. Errors of the connection are kept as their code
  (`ECONNREFUSED`) only.

### Commands with a secret (`vault_run`)

For programs that need the credential themselves, such as `npm publish`. `VaultRuns` (`services/vault/run.ts`) runs exactly the command
the person allowed, gives it the secret, and removes the value from the output (`services/vault/redact.ts`). **This protects against
accidents, not against a hostile agent**: [what it does not protect against](#what-vault_run-does-not-protect-against).

`vault_run { entry, program, args, secretIn, reason }`, for the same agents as `vault_ask`. The answer is the command, its exit code and the end of its output.

| `secretIn` | The command gets |
| --- | --- |
| `{ way: 'stdin' }` | the value on its standard input, with no line break added |
| `{ way: 'env', variable }` | the value in that variable |
| `{ way: 'login', usernameVariable, passwordVariable }` | a login's user name and password in two variables. The other ways give a login's password alone |
| `{ way: 'file', variable? }` | the path of a temporary file, in the variable, in place of `{file}` in `args`, or both |

- **Asking.** Without access it opens a request and waits, as `vault_ask` does, [10 minutes at most](#no-answer-yet); that tool is not needed first. The request, the access and
  the log hold `use: { command, secretIn }`. **A screen that shows a request must show both**, and say that this way protects against accidents only. A `once` is for that command with
  that `secretIn`, so one given through `vault_ask`, which has no `secretIn`, does not cover it.
- **The command as text**: each argument is one word; one that is not plain is in quotes as JSON writes it, so no two commands read the
  same. An argument with a shell sign (`&&`, `$(…)`) is always outside the entry's commands and asks each time.
- **No shell.** Arguments reach the program as they are. On Windows a `.cmd` or `.bat` program (`npm`) can only run through `cmd.exe`: oIDE
  uses Windows' own, puts each argument in quotes, and refuses arguments with ``& | < > ^ % ! " ( )`` or a line break.
- **The program**: a name is looked up on the PATH only. PATH folders that are relative, empty or inside the agent's folder are left out,
  also for what the command starts. A path is read from the agent's folder and shown in full, so it does not count as `npm`. It runs in the agent's worktree or project folder.
- **The environment** is the agents' allow-list plus the variables named. Refused as names (`isForbiddenVariable`): everything on that list
  (`PATH`, `HOME`, proxies), loaders (`LD_*`, `DYLD_*`), start files and options (`BASH_ENV`, `NODE_OPTIONS`, `PYTHONPATH`, `JAVA_TOOL_OPTIONS`, …) and
  programs that others start (`GIT_SSH_COMMAND`, `EDITOR`, …), in upper or lower case.
- **The temporary file** is in `<userData>/vault-run/`, mode 0600 in a folder of mode 0700, and is deleted when the command ends, fails or oIDE quits. The folder is emptied at every start.
- **It ends** after 10 minutes, and at once on revoke, when the entry is removed, on archive, on lock, at quit, and when the CLI drops the call. The whole
  process group goes: SIGTERM, then SIGKILL after 2 seconds (Windows: `taskkill /T /F`). What a command leaves running ends with it. A
  `once` is used up at the start, so it is not in the list to revoke; removing the entry, a lock or Archive stops that command.
- **Output**: the last 1 MB of each stream is read and the last 30,000 characters go to the agent. The value is removed first, so no piece is left at a cut.
- **Removed**: the value as it is, in Base64 (also inside a longer text, such as `user:password`), URL-encoded and escaped in JSON (also in JSON inside JSON) or HTML, and a login's
  user name. Also each line of the value, the value of a setting (`NAME=value`, `name: value`, also when it is the only line) and each text in JSON, of 8 characters or more.
- **Not for SSH keys** (`wrong_kind`).
- **Logged**: the command and `secretIn`, then the same with `result`: `ok`, `code` (the exit code) and `stopped` (`revoked`, `removed`, `archived`, `locked`, `cancelled`, `timed-out`, `quit`).
- **Permission modes and rules do not count here**, plan mode included: only the access does.
- Telemetry: `vault_command_run`.

#### What `vault_run` does not protect against

- **A command that hides or sends the value.** It can print it in another form (reversed, in hex, compressed, one letter a line, half on each stream), write it to a
  file the agent reads, or send it to any host. oIDE does not look at what a command does.
- **A secret inside a line of another layout**, printed alone: the password in a `.netrc` line or in a URL (`https://user:password@host`). Only the whole line is known. Also a setting value under 8 characters.
- **Code the agent can change.** `npm publish` runs the scripts in `package.json`, and a script given by its path can be edited after the yes. Session and always access let every command through that begins with the entry's words, whatever follows.
- **Other programs of the same OS user**, agents included, while it runs: they can read its environment (`/proc/<pid>/environ`), its memory and the temporary file.
- **What the program keeps**: its own logs, caches and settings (`gcloud auth` saves a sign-in), and what it did before a revoke.
- **A process that leaves the group** (`setsid`, a service it asks to start). On Windows also what is still running once the command itself has ended.
- **The file after a crash**, until oIDE starts again.

### Asking (inside main)

`request({ agent, entry, use, reason })`, with `use` as `{ host }`, `{ host, method, url }` or `{ command }`. The caller says which agent asks; it must know that itself, not from the agent.

- **`{ state: 'allowed', access, done }`**: this one use may go ahead. Call `done({ ok, code, stopped })` after it, for the log. The check and
  the use of a `once` are one step, so two uses at the same moment cannot share it.
- **`{ state: 'waiting', request }`**: the person has not answered. The same agent, entry and use again gives the same request, with its first reason.
- A reason is needed, at most 1,000 characters; at most 5 requests are open per agent (`too_many`).
- `invalid_host` and `invalid_command` refuse what the person could not read as it is, such as a command with a line break or an
  invisible character. The orchestrator cannot ask (`forbidden`).
- **`onClosed(fn)`**: a request is not open any more, with the answer or `gone` (its agent, entry or project went away), and `{ request, tell }`; `tell`: the agent is there and does not know yet. After a yes, call `request` again: that uses the access.
- **`ask(…)`**, for `vault_ask`: as `request`, but it uses nothing and has no `done`. It answers with the entry's name and kind too.
- **`sshKeys(agent)`** and **`useSshKey({ agent, entry, hostKey })`** are for the [SSH agent](vault-ssh.md#one-for-each-agent-agent-socketsts): the keys it may offer, and one login. Neither opens a request.
- **`onEnd(fn)`**: access ended before its time. Close the uses under way with it (`access` is its id; without one, all of the entry) and return how many. A `once` is used up when its use starts, so only removing the entry reaches that use.
- **`countOpen(fn)`**: how many uses are under way with each access, for `listWithOpen`. Whoever adds a kind of use registers one, as `run.ts`, `fetch.ts` and the SSH sockets do.

### Answering

| Command | Input | Answer |
| --- | --- | --- |
| `vault.listReasons` | | `{ agent, reason }` of each agent that waits, also while the Vault is locked; nothing from before a restart, and never for which entry |
| `vault.listRequests` | | the open ones, oldest first: agent, project, card or schedule, who started it, `unattended`, entry, `use`, `outside`, `reason`, and `hostKeys` when the yes also covers a server's keys: show their fingerprints. Then answered ones whose agent [could not be woken](#no-answer-yet) (`untold`); they cannot be answered again |
| `vault.answerRequest` | `id`, `decision` (`once`, `session`, `denied`, or `always` with `to` and `passphrase`) | `{ request, decision }` |
| `vault.listAccess` | | `{ access, damaged }`; each access with `usedAt` (its last use, from the log, so also after a restart; missing for uses logged before 2026-12-28) and `open` (how many uses are under way with it; missing for none). What is damaged lets nobody in and can only be revoked |
| `vault.giveAccess` | `how: 'session'`, `entry`, `agent`; or `how: 'always'`, `entry`, `to`, `passphrase` | the access |
| `vault.revokeAccess` | `id` | `{ closed }`: how many uses under way were ended |
| `vault.listUses` | | for each entry that was used: `at`, and the `agent` with its name of now and whether it still `exists` |

- **Who may** ([`requirePerson`](#is-it-the-person)): `once` and `session` are `approve`, `always` is `always`. Denying, revoking
  and looking need no passphrase; the orchestrator is refused those too.
- **An answer counts for that open request only.** Any other id is `not_found`, also when it was closed while the passphrase was checked.
- `always` for the project without the mark is refused for an unattended agent (`unattended`), since it would not let it in.
- Other open requests that new access covers are closed with it.
- **One `always` per holder**: giving a project another mark replaces the old access and ends the uses under way with it.
- An agent can have session and always access at once. Each is revoked on its own.
- **Event** `vault.accessChanged`: `{ entry }`, also after a use. Read the lists again.
- **Logged**: each request, decision, use and result, also of a request that access given meanwhile covers, and `no-answer` for a request that nobody can answer any more, or, with `stillOpen`, whose agent went on without an answer. What cannot be
  logged is not allowed; a revoke works all the same.

## The audit log (`store.vault.log`, `vault/log.ts`)

Schemas: `packages/protocol/src/vault.ts`. A row is `{ seq, at, event }`, and the event one of:

| `kind` | Holds |
| --- | --- |
| `access` | an agent's request, a decision or a use: agent, project, `work` (card or schedule), `startedBy`, entry, `reason` (the agent's own words), `target` (host, with method and path for a web request, or command and `secretIn`), `ask` (the rows of one request, its decision and the use that followed have the same), `access` (what let the agent in, or was given or revoked: id, when it was given, to whom), `decision` (`once`, `session`, `always`, `denied`, `no-answer`, `revoked`), `stillOpen` (with `no-answer`: it can still be answered), `decidedBy` (`person` or an earlier `grant`), `result` (`ok`, and an HTTP status or exit code or why it was `stopped`, and `signed` for an SSH login), `unattended` (with `always` for a project) |
| `person` | `create`, `unlock`, `lock`, `recovery-code-used`, `recovery-code-replaced`; with an entry `add`, `edit` (and `changed`, which parts), `replace`, `remove`, `show`, `copy` |
| `system` | about [what oIDE keeps for itself](#system-entries): `moved` (with the kind), `added`, `replaced` (with `rev`), `removed`, and `used` with the agent that started with it, or without one for the person's own connection test |
| `oide` | `restarted`, which leaves the Vault locked; `host-keys-saved` with the entry, the host and the fingerprints |

| Call | What it does |
| --- | --- |
| `append(event)` | adds a row with the time of now. In the caller's `transaction`, the row and its change are written together or not at all |
| `list({ entryId, agentId, projectId, before, limit })` | newest first, 50 a page (at most 200); `next` is the `before` of the next page. `unreadable` counts rows passed that cannot be read |
| `lastUses()` | the newest row with a `result` for each entry, from `seen()` |
| `seen()` | those, the access that `ended` and the entries that were `removed`, and each agent and project in the log by the name it had last. Reads the whole log once after an unlock, then only new rows; a lock forgets it |
| `onAdded` | a function to run after rows were written: `core.ts` sends `vault.logChanged` |
| `check()` | the places where something is wrong, each `{ from, to }`: the good rows before and after it, or the time of a cut-off newest row. Empty when nothing is |

- **The callers write to it**, today `VaultService`, `VaultEntries` and `VaultAccess`. `VaultStore` logs only system entries itself: of the others it does not know who asked, or why.
- **No value.** No field is for one, and a field the row does not have is refused. Hosts and commands go in as the agent gave
  them, before any secret is filled in; the caller must keep to that, since a text cannot be checked for it.
- **Names are copies.** Removing an entry keeps its rows, with the name it had at the time.
- **No call deletes or changes a row**, so the log only grows.
- **The chain.** Each encrypted row holds a keyed hash over the row before it. Number 0 in the table is not a row: it keeps
  the number, hash and time of the newest one, encrypted, so a cut-off end shows. Logging goes on after damage, and the
  break stays visible.
- **While locked**, `append` keeps rows in memory, and the next unlock writes them with their own time. **They are lost if
  oIDE stops before that unlock**, except the removal of [a system entry](#where-a-models-key-is-securitymodel-keysts), which leaves a note in the database. An unlock that cannot write them fails, and the Vault stays locked.

The person reads it on [the Vault's screen](screen-vault.md#the-log), with the Vault open and without the passphrase:

| Command | Input | Answer |
| --- | --- | --- |
| `vault.readLog` | `entryId`, `agentId`, `projectId`, `before`, `limit`, each optional | `{ rows, next, existing, agents, projects }`: a page, which of its agents can still be opened, and every agent and project to filter by |
| `vault.checkLog` | | `{ problems }`, from `check()` |

- **Event** `vault.logChanged`: `{}`, after rows were written. It says nothing of them; read the newest page again.
- **An answer for all agents of the project** keeps the agent that asked on its row; access given to a project in advance, or revoked, has none.
- **A use joins the request before it** only when it is the same agent, entry and reason, the use is what was asked for, and the same access let it in; else it is a row of its own.

What the log cannot show:

- **What a deleted log held.** Emptying the table is reported, but not what was in it. Deleting the whole Vault or the
  database leaves nothing to check.
- **An older copy put back**: of the whole log, or of the whole database. It is a valid log that ends earlier.
- Rows that waited in memory when oIDE stopped.
- Changes by someone who has the vault key, for example from oIDE's memory: they can write a new, valid log.

## SSH keys

`git` and `ssh` in an agent log in with a key that stays in oIDE's memory: each agent has [an SSH agent of its own](vault-ssh.md#one-for-each-agent-agent-socketsts).
It offers the keys that agent may use and signs only for a server whose host key is saved in the entry. Once is one login.
A board's planning agent has no shell: oIDE [runs `ssh` for it](vault-ssh.md#for-a-planning-agent-vault_ssh).
Revoke, archive and lock also end the `ssh` that logged in with the key. It needs OpenSSH 8.9 or later as the client; on Windows, only Windows' own OpenSSH.

## What it does not protect against

- A weak passphrase, guessed on a copy of the files; a recovery code kept on the same computer.
- Someone who controls the OS account while the Vault is open: the key is in oIDE's memory. Strings that held a passphrase
  or a value cannot be overwritten in JavaScript.
- An older copy of the whole Vault put back, or entries deleted. After a restart also an older copy of an entry that was only changed, and
  access that was revoked, or an entry that was removed, when the log was deleted too. For the log, see above.
- Old database backups: they open with the passphrase and code of their time, and may hold entries removed since. Revoke a
  removed credential at its provider too. Backups from before [the move](#the-move-servicesvaultmovets) hold model keys and MCP tokens as `SecretStore` kept them.
- A model key in a running agent, or a secret variable in a running MCP server: it is in that process's environment, which other programs of the same user can read. The token of a remote server never leaves main.

Tests: `packages/store/test/vault-log.test.ts` for the log, and `packages/store/test/vault.test.ts`, which also searches the raw bytes of the database, its WAL file and a
`VACUUM INTO` copy for texts, passphrases, codes and the key. For the commands: `services/vault/vault.test.ts`,
`services/vault/entries.test.ts`, `services/vault/access.test.ts` (who is let in, as a table), `services/vault/ask.test.ts` (`vault_list` and `vault_ask` over HTTP, with a real supervisor and the fake CLI), `services/vault/waiting.test.ts` (no answer in time, late answers, unlock, restart, Max running, with a fake clock), `services/vault/push.test.ts` (the alerts on a phone, through the real sender), `services/vault/fetch.test.ts` (against servers on this computer that echo the credential), `services/vault/run.test.ts` (real processes), `services/vault/ssh-run.test.ts` (a real `sshd`), `services/vault/planner.test.ts` (the subagents of a research and a planning agent), `test/security/board-plan.test.ts` (a planning agent's subagents, through the main services) and `services/vault/redact.test.ts`, `services/vault/ssh/*.test.ts` (real `git`, `ssh` and `sshd`), `services/vault/person.test.ts`, `server/http.test.ts`, `handlers/vault.test.ts` (which searches the
answers, events, logs and errors for passphrases, codes and values) and `test/integration/vault.test.ts`.
