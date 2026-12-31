# Security review of the Vault

2026-12-28, on `main` at `df523bd2c` plus the fixes below, by an agent that did not build the [Vault](vault.md). It compares the code with
the oIDE doc "Vault spec" (2026-12-27), above all its three threats: a stolen disk, someone on the running machine, and a
misbehaving agent. All credentials were made up. The [verdict](#verdict) is at the end.

- **The attacks are tests**: [`test/security/vault.test.ts`](../../../test/security/vault.test.ts), numbered as the points here. `pnpm test test/security/vault.test.ts`
  runs them against the real store on a database file, the real web server, real commands and web requests. A test named "a known limit"
  shows what still works, so that a change to it is noticed.
- **Severity**: *high*, an agent or thief gets a value or approves itself; *medium*, it gets around one of the person's decisions or
  prepares that; *low*, it learns or disturbs something, or only an accident is prevented.

## Findings that were fixed

| | Severity | What | How to repeat it | State |
| --- | --- | --- | --- | --- |
| F1 | High, on a server | **Entries could be changed without the passphrase.** A program could rename an entry just before the person reads a request for it, put its own SSH key or value in one, or delete it. It could also make the Vault first, with a passphrase it knows, and wait for real keys to go in | Take the session token from the page and send `vault.editEntry`, `replaceValue`, `addEntry` … to `/_oide/invoke` with a made-up tab id | Fixed: on a server these commands need [the tab's proof](vault.md#is-it-the-person). Tests: point 3 |
| F2 | Medium | **A revoke could be undone in the database.** An agent runs as the same OS user as oIDE, so it could copy its row of `vault_grants` and write it back after the revoke. The same with an old row of an entry, and its old hosts or value | `INSERT` the copied row with any SQLite program while oIDE runs, or before the next start | Fixed: a blob that was replaced or removed reads as damaged, and access that the log says ended, or an entry it says was removed, does not count after a restart either. Left over: L1. Tests: point 1 |
| F3 | Low | **A Claude sign-in in what an agent asks was kept or sent** (hard rule 3): in its reason, command or address, in requests and the log; and in the headers or body of a web request, or where its credential goes (such as the user name for Basic), which oIDE would have sent | `vault_ask` with a made-up `sk-ant-oat…` in `reason`; `vault_fetch` with one in `body` or `credential.username` | Fixed: `claude_sign_in`, also while locked. Tests: point 10 |
| F4 | Low | **The card for a web request did not say what it leaves out**: the agent also chooses the headers and the body | `vault_fetch` with `POST` and a body | Fixed: the card says so. Test: `VaultCard.test.tsx` |

15 of the tests fail on the code before F1 to F3 were fixed.

## Known limits

None lets an agent approve a request. "The spec accepts" quotes the Vault spec. Two of medium severity, L2 and L3, were also
accepted by the person on 2026-12-28, in their own comment (`m_enriqnw2yn`) on the card "Security review of the Vault before real keys go in":
"I accept L2 and L3 as known limits of the Vault."

| | Severity | What | State |
| --- | --- | --- | --- |
| L1 | Low | After a restart, an old row of an entry that was only changed counts again (its hosts or value of then). Whoever deletes the log too, or puts back every table of the Vault, can also undo a revoke and bring back a removed entry; a deleted log shows | The spec accepts: "Someone with access to the files can still delete the log or restore an older copy." |
| L2 | Medium | An Always for `npm publish` also covers `npm publish --registry https://elsewhere`. A project's `.npmrc` and the scripts in its `package.json` can send the token away too, and a command can print it in hex. The log has the whole command | **Accepted by the person.** The spec accepts: "The third way protects against accidents, not a hostile agent: a command can encode the value or send it elsewhere, and other programs of the same user may read it while it runs." |
| L3 | Medium | On a server an agent can start another agent with the page's token, which then counts as started by the person, and gets what the project's agents have without the tick for unattended ones. It can read another agent's MCP secret, or set `SSH_AUTH_SOCK` to another agent's socket and log in as that agent (`AgentSockets`: a process with that variable counts as the agent's). All three have a test; the one with `SSH_AUTH_SOCK` was shown on Linux only, since oIDE reads that variable of a process only there | **Accepted by the person.** The spec accepts: "Since all agents run as one OS user, a determined one may be able to pose as another agent and use its grants, or tamper with oIDE itself where that user can write to its files." |
| L4 | Low | Values that were used stay in oIDE's memory as strings after a lock (measured, see point 2), and could be in a core dump or a crash's minidump | The spec accepts: "An unlocked vault, against someone with admin rights or control of your account: they can read memory or record the passphrase." |
| L5 | Low | Entry names, notes and hosts an agent was told are in its transcript, in plain text in `oide.db` and in the CLI's own files. The spec says a thief "sees only that a vault exists and its rough size" | Open. No value is there. Do not write anything secret in a name or note |
| L6 | Low | On a server a program can, without the passphrase, read names, notes, hosts, requests, who has access and the log; it can deny, revoke and lock | Open. It can stop work, not start it |
| L7 | Low | On a server a program can make the Vault before the person does. No entry goes in (F1), but the person cannot use it | Fixed after the review, on 2026-12-28: the person [removes it](vault.md#removing-it) on its locked screen and makes their own. Test: point 3 |
| L8 | Low | A program that keeps guessing keeps the wait going, up to 5 minutes at a time, and the person waits too | Open. One count for all callers is what stops the guessing |
| L9 | Low | An entry for `localhost:3000` trusts whatever program listens there, over plain HTTP | Open. The entry has to name that host and port |
| L10 | Low | A server's SSH key is read from `known_hosts` when the entry is saved, and an agent can write there before | Open. A login is signed for one session with that server only, so it cannot be used at the real one. A key that was not known is shown on the request |
| L11 | Low | On a server a program can lock the Vault and remove it without the passphrase (`vault.remove`, added after the review). It gets no value, and a copy of the database is made first, which the person's passphrase still opens | **The person's choice** on 2026-12-28: one behaviour on the desktop and on a server. A program there could already delete the rows in `oide.db`. Test: point 3 |
| L12, L13 | Medium | Text from the web and access without a question, in research and planning agents | **The person's decision is still to come**: [below](#research-and-planning-agents-2026-12-31) |

## What was tried

### 1. Encryption

- 50 saves of the same content gave 50 nonces. A blob moved to another row or table does not open. The header asks scrypt for N 2^17, r 8 (128 MB).
  2,000 recovery codes were all different, with all 32 letters at every place: 160 random bits.
- The database, its WAL and shared-memory files, a `VACUUM INTO` copy (how `backups/` are made) and the copy of a damaged database were searched for
  a name, note, host, command, reason, value, passphrase and code: none. What shows is how many rows there are, their size and random ids. A replaced or removed blob is gone from the file and the WAL.
  For L5, all of oIDE's data folder was searched after a use.
- Rows were put back while oIDE runs and after a restart: F2, L1.

### 2. Memory and traces

- Another process read the memory of one that made a Vault, read an entry 20 times and locked it. The vault key was there once before the
  lock and not at all after it. After the lock and garbage collection, 42 copies of the value and 1 of the passphrase were left: L4.
- Logs at the most talkative level, without the redactor, and every event to the windows were searched after commands that worked and that failed. With all
  of oIDE running, every file in its data folder and in the project was searched too. No value, passphrase or code.
- Read, not attacked again: temporary files, crash reports, the clipboard and telemetry have tests of their own (`run.test.ts`, `handlers/vault.test.ts`,
  `clipboard.test.ts`, `observers/vault.test.ts`). Toasts with an entry's name go at a lock.

### 3. An agent approving itself

Every `vault.*` command was sent over HTTP with the token, a made-up tab id and a made-up proof. A new command fails the test until it is judged:

| Without the passphrase | Commands |
| --- | --- |
| Refused | `create` (when there is one), `unlock`, `recover`, `replaceRecoveryCode`, `confirmTab`, `reveal`, `addEntry`, `makeSshKey`, `editEntry`, `replaceValue`, `replaceSshKey`, `removeEntry`, `giveAccess`, `answerRequest` with any yes |
| Allowed, only reads and holds no value (L6) | `status`, `listEntries`, `readEntry`, `listRequests`, `listReasons`, `listAccess`, `listUses`, `readLog`, `checkLog` |
| Allowed, only takes away (L6, L11) | `lock`, `remove` (a locked one), `revokeAccess`, `answerRequest` with a no, `clearCopied` (does nothing on a server) |

Another tab's proof, a proof sent again after a lock, and a call sent again without its proof are refused. The page has its proof only in memory.

### 4. Other ways around

- The orchestrator (`oide_invoke`) is refused every command twice: by the catalogue, whatever its settings, and by the Vault.
- An agent in Bypass, in a project whose `.oide/permissions.json` allows the Vault's tools, still waited for the person. An answer to a
  permission with the id of the Vault's request did nothing. "Allow all" is the same broker, which does not know these requests.
- Agents that an Autopilot agent started are unattended too. Extensions have no code that reaches the Vault.
- One agent's MCP address refuses another's secret. An agent that reads the right secret from disk can use it: L3.
- Added 2026-12-31: a web page that tells a research agent's subagent to ask for an entry and to run `ssh`. It could do neither, also with access for the session: main
  refused the Vault's tools and asked nobody, and the subagent has no tool that runs a program. The research agent itself was refused the raw page.

### 5. SSH

- The agent's socket signed only a login, in the session of a server that had proved its key. It refused a commit, a file signature, a login in another session,
  one before the server was known, and everything on a forwarded connection.
- With the real OpenSSH and a local `sshd` (`ssh/agent.test.ts`, `ssh/agent-sockets.test.ts`): a second server, a changed host key, `ssh -A`,
  `ssh-keygen -Y sign`, another agent whose ssh config names the socket (with `SSH_AUTH_SOCK` set to it, it does get in: L3), and a revoke during a session.

### 6. Web requests

- Ten look-alike hosts, among them other ports, subdomains, a user name before the host and other letters: none passes as the entry's. A redirect to another server is
  not followed. Headers that change where a request goes are refused. A value the server sends back is removed as it is, in Base64 and URL-encoded.
- DNS: the certificate must be valid for the name that was checked (`fetch.test.ts`, HTTPS), so another address does not get the value. Not for `localhost`: L9.

### 7. Commands

- `;`, `&&`, `$(…)`, `>`, line breaks, hidden characters, another letter that looks the same and `./npm` do not count as the entry's command. There is no shell.
- The secret goes in no variable that changes how a program starts (`PATH`, `LD_PRELOAD`, `NODE_OPTIONS`, `GIT_SSH_COMMAND` …). A program planted in the working folder does not run in place of the real one.
- More arguments, `.npmrc`, scripts of the project and an encoded value get through: L2.

### 8. The request card

- A command with hidden or reversing characters is refused, and shown as codes in a reason. A very long one is all there, scrolls, and opens in full. The agent, project and starter come from
  oIDE, though an agent chooses its own title. An agent can have 5 open requests.
- No click or key counts in the first 700 ms (`VaultCard.test.tsx`).

### 9. The passphrase

- 30 wrong tries at once, over six commands and 30 tabs: 3 were looked at, the rest had to wait, and then the right one too, up to 5 minutes (L8).
- Over plain HTTP every command but the status is refused before the passphrase is looked at.
- A second proxy: every value of `X-Forwarded-Proto` must be `https`. oIDE's own nginx overwrites it with what it sees, so with an HTTPS proxy in
  front of it over HTTP the Vault stays closed. An outer proxy that takes plain HTTP and speaks HTTPS to oIDE's looks secure to it; oIDE cannot see that.

### 10. Hard rule 3

- Sign-in tokens, also with broken lines, hidden characters or in capitals, and the sign-in as JSON, are refused in every field of an entry, in a new value, and in
  an agent's reason, command, address, headers and body, and in the user name, header and field names it gives for the credential (F3). It finds a mistake, not someone who hides the text.

## Model keys in the Vault (2026-12-28)

A later change: [system entries](vault.md#system-entries) and the move of the model keys. Reviewed by the agent that built it, not by an independent one. The attacks are point 11 of `test/security/vault.test.ts`,
with `handlers/settings.test.ts`, `services/vault/move.test.ts` and `test/integration/vault-model-keys.test.ts`. **No finding of high or medium severity is open.**

What it changes: before, an agent on a server could read every model key at any time, from `oide.db` and the key file beside it. After the move it needs the passphrase.

What was tried, and held:

- **An agent that wants one**: `vault_list` does not show it. `vault_ask`, `vault_fetch`, `vault_run` and a request inside main answer `not_found` for its id, its model's name and the marker of the move, open and locked. No command gives
  access to one, shows, edits or replaces it.
- **Without the passphrase, on a server**: `vault.moveIn`, `vault.removeSystem` and saving a key that goes to the Vault are refused. `vault.listSystem` and `settings.modelKeys` are allowed: they hold names and ids, no value (L6). The orchestrator is refused the Vault's commands.
- **Traces**: the key is in no answer, event, log file or readable byte of the database, its WAL or shared-memory file after the move, and `secrets` has no row for it.
- **The move stopped** at each step, or with a key that cannot be read or comes back changed: every key is readable afterwards, from one place.
- **An old key put back**, now or after a restart, is `damaged`, and so is a row moved to `vault_entries`. A key planted in `SecretStore` after the move is not used.
- **Another address for the model**: the key keeps its binding in the Vault, so a changed base URL, provider or environment gets none.

| | Severity | What | State |
| --- | --- | --- | --- |
| M1 | Low | A program that can write to `oide.db` can delete the marker of the move while the Vault is locked. A key typed before the next unlock then goes to `SecretStore`, as before the move. After the unlock the log corrects that: the key is not used, and the screen offers to move it | Open, with a test. The person has to enter a key at just that time |
| M2 | Low | The row id has the id of the model, also while locked. It is made by oIDE, not the name the person gave, and the model's settings are readable in `oide.db` anyway | Open. oIDE must know who has to wait |
| M3 | Low | Backups of the database from before the move, among them the one an update makes, hold the keys as they were | Open. The offer says so, and advises a new key |
| M4 | Low | A program can delete the row of a key, on a server also by removing or changing the model with `settings.deleteCustomModel` or `saveCustomModel`, or lock the Vault. Agents on that model then do not start | Open, as L6: it stops work, and starts none |
| M5 | Low | A key removed while the Vault is locked leaves a readable note until the next unlock. A program that can write to `oide.db` can delete that note and put the old row back: then the key counts again. It can also write a false note: the next unlock then logs a removal that nobody made, and the key has to be entered again | Open. The key it puts back is one the person had entered, for the same address, and it cannot read it. Whoever wants a key gone for good revokes it at the provider |

**In a running agent** the key is in the environment of its process, as before, and other programs of the same user can read it there. That is the limit the spec names for L2 ("other programs of the same user may read it while it runs"), which the
person accepted for commands. It is now only so while such an agent runs, and no longer at any time. After a use the key stays in oIDE's memory as a string, also for the log redactor: L4.

## MCP tokens in the Vault (2026-12-28)

The second kind of [system entry](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts). Reviewed by a second agent that did not build it, with scripts against the real classes; the builder fixed what it found, and the fixes were
tested but not reviewed again. The attacks are point 12 of `test/security/vault.test.ts`, with `security/mcp-tokens.test.ts`, `services/vault/move.test.ts`, `test/integration/vault-mcp-tokens.test.ts` and, in `packages/extension-host`,
`oauth.test.ts`. **No finding of high or medium severity is open.**

What it changes: before, an agent on a server could read every OAuth token, header token and secret variable at any time. After the move it needs the passphrase.

| | Severity | What was found | State |
| --- | --- | --- | --- |
| T1 | High, on a server | A program could lock the Vault while a token was being refreshed, and delete the rows that say the tokens were moved. The new token then went to `SecretStore`, where it could read it. In the same way a token it planted there was used while the Vault was locked | Fixed: `McpTokens` remembers what the Vault had while oIDE runs, and a refresh that began with an entry is written to the Vault, kept in memory or dropped. The same when the whole Vault is removed or its header row deleted |
| T2 | High, on a server | `custom.setHeaderToken` and `custom.authorize` did not say for which address. While the person gave the passphrase, a program could change the address of the new server with `custom.save`, which needs no proof, and the token was then sent there | Fixed: both carry the address the person saw. They refuse when the record has another one, and bind to the one that was shown |
| T3 | Medium | A sign-in after the address was changed in `oide.db` kept the old credentials and bound them to the new address. No screen offers such a sign-in | Fixed: credentials for another address are deleted first (SEC-09) |
| T4 | Medium | An agent in a project that is not trusted, with a server from its `.mcp.json`, failed while the Vault was locked, though it gets nothing of that server | Fixed: the variable is not asked for |
| T5 | Medium | A server whose tokens live a minute or less was asked for a new one without end; older than this change, but each one now also wrote to the Vault and its log | Fixed: at most one refresh per request |
| T6 | Medium | Two refreshes at once lost the sign-in where a refresh token works once; older than this change, but agents that start together after an unlock make it likely | Fixed: one refresh at a time for a server, and a refused token takes away only itself |
| T7 | Low | After two failed writes, a kept token could replace a newer one | Fixed |
| T8 | Low | **A token renewed while the Vault is locked is only in memory.** oIDE stops before the unlock: it is lost, and the person may have to sign in again | Open: outside the Vault an agent could read it |
| T9 | Low | A program can give a server with a variable to more projects (`custom.save`, or in `oide.db`), or change its command in `oide.db`. The variable is not bound to the command, so the next agent that starts hands it to that program | Open. It needs the Vault unlocked, and who can do this can already read the variable from a running server's process. A changed command through `custom.save` deletes the variables. A remote token is bound to its address inside the entry |
| T10 | Low | A program removes the Vault while the person signs in to a server in the browser: that sign-in is then kept in `SecretStore`, as without a Vault. Or it deletes the rows of T1 while oIDE is not running: until the unlock, a planted token is used | Open, as L11 and M1. No token that was in the Vault gets out |

What was tried, and held:

- **An agent that wants one**: as with model keys, `not_found` for its id, its name and the marker of the move, with every tool and command.
- **Without the proof of the tab**: a sign-in, a header token, a save with variables and an import with secrets are refused, also for the orchestrator and while locked.
- **Traces**: no token in an answer, event, log file or readable byte of the database; also not one that a server gave while the Vault was locked. The proxy's 423 names the server and no value. `custom.tokens` gives ids only (L6).
- **A removal, a move or a lock during a refresh**: a removed server does not come back, and the new token ends in one place.
- **An old entry put back** is `damaged`; a token planted in `SecretStore` is not used.

M1 to M5 hold here too: the marker of the move, readable ids, old backups, deleted rows and the note of a removal. **Secret variables** are in the environment of the MCP server's process while it runs, or, for a server in a project's `.mcp.json` and on a
computer without `node`, in the agent's own. The log has one row per agent that starts with a server, not one per request.

## Research and planning agents (2026-12-31)

[Research](research.md) and [planning](kanban-boards.md#plan-with-an-agent) agents may use the Vault since 2026-12-31 ([ADR 0068](../../adr/0068-the-vault.md), its three amendments of that day). Research works with text from the web, which may try
to give an agent orders. Reviewed by the agent "Check Vault and SSH use by research and planning agents end to end", on `main` at `1684d38af`. It built neither the tools nor
[the barrier for web pages](security.md#web-pages-in-a-research). It did write the fixes of A1 and A2 below, and nobody else has reviewed those.

The attacks are point 13 of `test/security/vault.test.ts`: both kinds started as their dialogs start them, with the fake CLI calling over MCP. The attack with a planted page is in point 4, by the agent that built that barrier.
The logins are in `ssh/agent-sockets.test.ts` and `ssh-run.test.ts`, with a real `sshd`. What a person sees is in `e2e/vault-artifact-agents.spec.ts` and, at a phone's size, `e2e/phone-vault.spec.ts`.

**Two limits of medium severity, L12 and L13, wait for the person's decision.** No other finding of high or medium severity is open.

| | Severity | What | State |
| --- | --- | --- | --- |
| L12 | Medium | In a research, access for the session or always leaves no question between text from the web and a login. The report of a subagent that read a page can carry orders to the research agent, which has a shell. `code-researcher` and Claude Code's built-in subagents share that shell and its SSH agent, and nothing tells whose `ssh` it is | **The person's decision is still to come.** Narrowed: the subagents made for reading pages have no shell, and no subagent gets the Vault's tools. **Allow once** is one login, whoever makes it, and the next one asks. Tests named "a known limit": point 4, and `ssh/agent-sockets.test.ts` |
| L13 | Medium | The same for a planning agent, one step later: Plan cards… gives it a research record, and what a page planted may stand in that. With access for the session or always, and in Auto, `vault_ssh` then runs a command nobody was asked about | **The person's decision is still to come.** Read in the code, not attacked with a real model. In Manual the person is asked about each command, and "Always" is not offered for it |
| A1 | Low | A research or planning agent whose request had no answer for ten minutes lost its mark on Artifacts. Such agents are not on the Wall, so only the Vault screen still showed the open request | Fixed. Tests: `stores/agents.test.ts`, both e2e specs |
| A2 | Low | "Open agent" in the log, and the agent's name at an entry's last use, opened such an agent in Focus and not on its record or board | Fixed. Tests: `Log.test.tsx`, `e2e/vault-artifact-agents.spec.ts` |

What L12 means for a subagent that reads the web: `web-researcher` and `fact-checker` cannot use the access themselves, whatever a page says. They can only report, and the research agent decides what to do with the report.
A built-in subagent such as `general-purpose` has the shell. Only the contract keeps web pages from it.

What was tried, and held:

- **Without a yes**: in Manual, Accept edits, Plan and Auto both kinds waited for the person, nothing reached the server, and an answer to a permission with the id of the Vault's request did nothing. Bypass is refused to research; planning runs in Auto instead.
- **A yes to the command of `vault_ssh`**, also sent as Always, is no yes to the key: the Vault still asked.
- **Another agent's access**: once and for the session, given to one agent of each kind, served no other agent of either kind.
- **Subagents of both kinds** were refused every tool of the Vault, also where the project has access for good, and nobody was asked. The agent's own next call worked.
- **The login that failed on 2026-12-31**: a real `ssh` with a research agent's launch environment is refused before the request and while it waits, and logs in after the yes. The person's own `SSH_AUTH_SOCK` does not get through.
- **The person's way there**: the request shows in the conversation of the record or the board, also when the Vault was unlocked only after the agent asked. The message, the mark on Artifacts and the Vault screen lead to it. The log
  names the right agent and project for each request and use.

**Only tested on Linux**, all of it. The agents were played by the fake CLI, not by a real model. The phone was a browser at a phone's size. The desktop notification and the push alert have tests of their own and were not clicked here.

## What could not be tested

Everything ran on Linux.

- **macOS and Windows**: SSH logins and how a revoke finds the `ssh` there (`lsof`, named pipes, Windows' own OpenSSH), `cmd.exe` arguments, and who can open the temporary file.
- **Crash dumps**: whether an Electron minidump holds the key of an unlocked Vault. oIDE uploads none.
- **A real phone and a real HTTPS proxy**: the phone tests use a browser in a phone's size, and HTTPS is told by its header.
- **The strength of AES-256-GCM, scrypt and Node's `crypto`** was taken as given.

## Verdict

**Passed on Linux: every finding of high or medium severity is fixed with a test, or is a limit the person accepted (L2 and L3); what only runs on macOS and Windows was not tested.**

That was the verdict of 2026-12-28. Since 2026-12-31 it does not cover [research and planning agents](#research-and-planning-agents-2026-12-31): L12 and L13 wait for the person's decision.
