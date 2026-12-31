# Vault

An encrypted place for the credentials your agents need: tokens, logins, SSH keys and small files. An agent can use an entry only
when you allow it. It cannot ask for the value: oIDE signs in, sends the web request or runs the command for it.

Agents that write code, agents of an artifact (a design, a doc, a whiteboard or a board), [research agents](#research-agents) and a board's
[planning agent](#planning-agents) can ask. Reviewers, a board's triage agent, video export agents and the orchestrator cannot.

The Vault is in the left rail under Source control (on a phone: **More › Vault**).

**Before you put a key in**, read [what the Vault protects against and what it does not](/guide/security-model#the-vault). In short:
a program that gets a credential can pass it on, so give each entry a credential that can do one job only.

## Create the vault

1. Open **Vault** and choose **Create vault…**.
2. Choose a passphrase of at least 12 characters. Four or more random words are strong. You enter it after every restart of oIDE.
3. **Save the recovery code** that comes next, on paper or in a password manager on another device. It opens the vault if you forget the passphrase.
   oIDE shows it only this once.

If you lose both the passphrase and the code, the entries are lost. Nobody can get them back for you. You can then
[remove the vault](#remove-a-vault-you-cannot-open) and create a new one. If only the code is lost, or
someone else may have seen it, unlock the vault and choose **Replace code…** under **Recovery**. The old code stops working for the vault, but still
opens [database backups](#edit-replace-show-and-remove) made before that.

## Add an entry

Choose **Add entry**, then:

| Field | What to put in |
| --- | --- |
| Kind | Token, Login (user name and password), SSH key or File (text, such as a key file, at most 64 KB) |
| Name, Note for agents | What it is and when to use it. Agents can read both, so write nothing secret there |
| Value | The credential. It is hidden after you save it |
| Can be used for | The web addresses (`api.example.com`) or commands (`npm publish`) it is for. Anything else asks you each time, even when the agent has access |

An address is one exact host: `github.com` does not cover `api.github.com`. A command covers everything that begins with those words, so
write `npm publish` rather than `npm`.

oIDE refuses your Claude sign-in in every field. It belongs in the Claude Code CLI only.

## Make an SSH key for one GitHub repository

GitHub's deploy keys work for a single repository, which makes them a good fit.

1. Choose **Add entry**, the kind **SSH key**, and **Generate a new key**. Name it after the repository, and add the address `github.com`.
2. Choose **Add entry**. The entry opens with its **Public key**: copy it. The private half stays in the vault.
3. On GitHub, open the repository's **Settings › Deploy keys › Add deploy key**, and paste it. Tick **Allow write access** only if agents
   should push.
4. The repository's remote must be an SSH address: `git remote set-url origin git@github.com:you/your-repo.git`.

An agent with access then runs `git push` as usual, and oIDE signs the login. What to know:

- **It needs OpenSSH 8.9 or later** on the computer oIDE runs on (`ssh -V`). On Windows that must be Windows' own OpenSSH, not the one in Git for
  Windows, and no login has been tried there yet.
- **An agent that started before you made the vault** cannot use SSH keys yet: stop it and resume it.
- **The first time, the request may show the server's key.** Compare it with
  [the fingerprints GitHub publishes](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints).
  oIDE then signs only for a server with that key.
- **Allow once is one login**, so `git fetch` and then `git push` ask twice.

## Answer a request

When an agent needs an entry it asks, and its tile and **Needs you** say so. Open the agent: the request in Focus shows the entry, the agent and who started it,
the exact command, address or host, and the reason in the agent's own words. Read the command or address: that is what you allow.

| Answer | What it allows |
| --- | --- |
| **Allow once** | This one use |
| **This session** | This agent, until it is archived, oIDE restarts or you revoke it |
| **Always…** | This agent, or all agents in the project, until you revoke it. Needs your passphrase each time |
| **Deny** | Nothing. The agent is told to carry on without it |

**This session** and **Always…** cover only the entry's own addresses and commands, and are not offered for anything else.

[Permission modes](/guide/agents-and-permissions#the-vault-asks-in-every-mode) make no difference: an agent in Auto or Bypass asks too. "Allow all" does not answer these
requests, and neither can the orchestrator.

After 10 minutes without an answer the agent carries on with other work or ends its turn. The request stays open, and when you answer it oIDE tells the
agent.

## Give access for Autopilot

Agents that Autopilot or a schedule starts work while nobody watches. They wait for you like the others, also when the project has access,
unless you say otherwise:

1. Open the entry, then the tab **Access**, and choose **Give access**.
2. Choose **A project**, and pick it.
3. Tick **Autopilot and scheduled agents too**. It is off until you tick it.
4. Enter your passphrase and choose **Give access**.

Every agent in that project can then use the entry without asking, for its addresses and commands. Do this only with a credential
whose misuse you could live with.

In the same place you can give a project access without the tick, or give one agent access for this session or always.

## Research agents

A [research agent](/guide/screens/artifacts#research-with-an-agent) can use the vault like an agent that writes code, for example to look at a server over SSH. It asks you in the same way.

- **An entry with Always for a whole project covers that project's research agents too**, without a new question. That includes access you gave
  before research agents could use the vault. If you do not want that, revoke it and give access to single agents instead.
- **On a server it is told to run only commands that read**, unless you ask for more. oIDE cannot enforce that. To be sure, give the entry an
  account that has only the rights to read on that server.
- **Allow once is the safest answer in a research.** The agent works with text from web pages, and a page can hold orders for an agent. Once means
  you are asked again each time. The agents it hands work to cannot ask for entries at all, but the one that reads your code can use an SSH key you allowed for the session.
- **A research agent that started before you made the vault** cannot use SSH keys yet: stop it and resume it.

## Planning agents

An agent you start with [Plan with an agent…](/guide/screens/artifacts#plan-with-an-agent) can use the vault, for example to read an API that needs a token or to look at a server. It asks you in the same way.

- **It can run a command with a secret on this computer**, which it otherwise cannot. You see the exact command each time, unless you gave lasting access for it.
- **An entry with Always for a whole project covers its planning agents too**, without a new question, also when you gave that access earlier.
- **It is told to change nothing at the service.** oIDE cannot enforce that. To be sure, give the entry a credential that can only read.
- **It can run a command on a server with an SSH key.** It has no terminal of its own, so oIDE runs `ssh` for it. You allow the key at that server as for any agent, and **Once** is one command.
  Depending on its [permission mode](/guide/agents-and-permissions) you are also asked about the command itself.
- **On a server it is told to run only commands that read**, unless you ask for more. oIDE cannot enforce that. To be sure, use an account that can only read on that server.
- **Your `~/.ssh/config` does not count there.** The agent needs the full address of the server. Short names from that file and servers behind a jump host do not work.
- **Revoke, lock and archive close the connection.** What a command had already started on the server can go on there.
- **The agents it hands reading to** cannot use the vault at all.

## Revoke access

On the tab **Access** of the entry, **Revoke** works at once. It stops the next use, ends a command or web request under way and closes
open SSH connections. It cannot undo what an agent already did, and it does not change the credential itself.

## Edit, replace, show and remove

All on the tab **Details** of an entry:

- **Edit** its name, note, addresses and commands. A new address or command needs your passphrase, since agents with access can use it there too.
- **Replace value…** puts in a new value. Access stays as it is.
- **Show…** and **Copy…** need your passphrase each time, and are logged.
- **Remove…** takes the entry and all access to it out of the vault. The log keeps its rows. Database backups made before may still hold the
  encrypted value.

**Removing or replacing an entry does not end the credential.** It still works for anyone who has it. Revoke it where it came from too: delete
the deploy key on GitHub, revoke the token at npm, change the password.

## Read the log

The tab **Log** shows every request and use: when, which agent and project, the reason, the command or address, what was decided and how it ended. It
also shows what you did: unlocking, adding, showing, giving access. Filter it by agent or project, or open the tab **Log** of one entry.

Each time you open it, oIDE checks that no row was changed or is missing, and says so. The log cannot show that someone put back an older copy of all of it.

## Move your model keys here

oIDE keeps the API keys of [your own models](/guide/screens/settings) outside the vault, where it can read them by itself. On a server your agents can then read them too. Once you have
such a key, the unlocked vault offers **Move your model keys here** and names the models. Nothing moves until you choose **Move**.

After that:

- **After a restart, agents on these models wait** until you unlock the vault. They take no slot meanwhile. Agents on your normal Claude Code sign-in start as before.
- **New keys go into the vault too.** To save one in **Settings > Models**, unlock the vault first.
- The keys are listed under **Used by oIDE**, each with its own log. Agents do not see them there and cannot ask for them. An agent that runs on such a model has the key while it runs.
- **Old backups of oIDE's database may still hold the old copy.** To be safe, make a new key at the provider after the move, save it, and revoke the old one.

If something goes wrong during the move, all keys stay where they were. **Remove…** deletes a key; its log stays. A key cannot be moved back out: remove it, or replace it with a new one.

## Move your MCP tokens here

The same goes for the [MCP servers you added](/guide/screens/marketplace): their sign-ins, tokens and secret variables. The unlocked vault offers **Move your MCP tokens here** and names the
servers. You can move these and leave your model keys, or the other way round.

After that:

- **After a restart, agents that use one of these servers wait** until you unlock the vault, without a slot. Agents in projects without such a server start as before.
- **While the vault is locked, a running agent cannot use a server it reaches over the web.** It gets an error that says so. After you unlock, the next try works.
- **To sign in to a server, or to add a token or a variable, unlock the vault first.** The dialog says so.
- **To sign out**, choose **Remove…** beside the server under **Used by oIDE**. To sign in again, remove the server in the **Marketplace** and add it again. Removing a server there deletes its token too.
- **If oIDE stops while the vault is locked**, a sign-in that was renewed just before may be lost. You then sign in to that server again.
- **Old backups of oIDE's database may still hold the old copy.** To be safe, end the old sign-in or token at the service after the move, and add the server again.

Secrets of extensions and your voice key stay outside the vault.

## Unlock after a restart

The vault locks whenever oIDE stops: when you quit, after an update, after a reboot. Open **Vault**, enter the passphrase and choose
**Unlock**. It then stays open until oIDE stops or you choose **Lock now**.

- **Agents wait meanwhile.** The status bar says **Vault locked · 3 waiting**: click it to unlock. The agents carry on, or show their request.
- **Forgot the passphrase?** Choose **Forgot it? Use the recovery code**, and set a new passphrase.
- **After three wrong tries** you wait 5 seconds, then longer each time, up to 5 minutes.

### Remove a vault you cannot open

For when you lost both the passphrase and the recovery code, or when oIDE shows a vault you did not make. On the locked screen, choose
**Remove this vault…**, type `remove` and choose **Remove vault**. All entries, who has access and the log are deleted, and you can create a new vault.
The keys of your models go too if you moved them into the vault: enter them again in **Settings › Models**. So do the tokens of your MCP servers: remove each server in the Marketplace and add it again.

oIDE first saves a copy of its database in the folder `backups` of its data; the message names the file. The vault in that copy still opens with its own
passphrase or recovery code, so delete the file if you do not want to keep it. The credentials themselves still work: revoke them where they came from.

### Alerts on your phone

When oIDE runs on a server, your phone can tell you, so agents need not wait until you look. [Turn notifications on](/guide/run-on-a-server#get-notifications-on-your-phone)
on the phone once. You then get:

- **The vault is locked**: once after a restart, and once when the first agent waits for it. Tap it to unlock.
- **An agent asks for access**: about a minute after the request, unless you answered it by then. Several in that minute are one alert. Tap it to see the request.

The alert never says which entry, agent or project it is about, and you cannot allow anything from it. It goes away once you unlocked or answered elsewhere. On an
iPhone it stays until you tap it or open oIDE there: Apple does not let a website take it away.

Turn them off for a device under **Settings > Notifications > Vault alerts**, on that device.

On a server the vault opens only over HTTPS or on localhost, and asks for the passphrase once in each browser tab:
[Open the Vault over HTTPS](/guide/run-on-a-server#open-the-vault-over-https).

Internals: [vault](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/vault.md),
[vault-ssh](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/vault-ssh.md),
[screen-vault](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-vault.md).
