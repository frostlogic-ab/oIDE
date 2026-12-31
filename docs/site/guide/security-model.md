# Security model

oIDE runs agents that execute shell commands on your machine. The main risks are a malicious
repository or extension reaching your machine, and an agent going further than you allowed. This
page describes what oIDE does today. To report a vulnerability, see the
[security policy](https://github.com/frostlogic-ab/oIDE/blob/main/SECURITY.md).

## Your Claude account

These rules are part of every change to oIDE, and a test fails the build if code touches Claude
credential paths:

- oIDE starts **your own, unmodified** `claude` CLI. It never bundles, patches or re-implements it.
- Sign-in happens **only** in Anthropic's own flow, in a terminal running `claude`. oIDE has no login
  screen.
- oIDE **never reads, stores, logs or forwards** your Claude credentials. Agents get an environment
  built from an allow-list, not oIDE's full environment.
- oIDE makes **no direct calls** to Anthropic's API on your plan. Every model call goes through the
  CLI. ("Test connection" for a custom model refuses Anthropic and claude.ai hosts.)
- oIDE **respects plan limits**: a queue beyond Max running and no automatic retries on rate limits.

## The window

- The interface runs with context isolation, the Chromium sandbox and no Node.js access. A strict
  Content Security Policy allows no inline or remote scripts.
- The window cannot navigate away from the app or open new windows. Allowed https links open in your
  system browser.
- The interface talks to the rest of the app through one narrow bridge; every message is validated
  against a schema. File paths from the interface must sit inside a known project, worktree or
  artifact folder.
- Packaged builds set Electron fuses: no "run as Node", no `NODE_OPTIONS`, no `--inspect`, and the app
  refuses a tampered `app.asar`.

## Permission prompts

The CLI asks oIDE through oIDE's own MCP server, which listens only on 127.0.0.1, with a separate URL
and a random secret per agent. An answer is accepted only for the exact pending request; quitting
oIDE denies everything pending.

## Workspace trust

The first time you open a repository, oIDE asks whether to trust it. A cloned repository could
otherwise pre-approve dangerous commands. Until you trust it:

- its `.oide/config.json` setup command never runs, and it cannot set the default mode;
- allow rules in `.oide/permissions.json` are ignored (ask and deny rules still apply);
- project MCP servers in `.mcp.json` are skipped;
- `.oide/extensions.json` cannot turn extensions on;
- project techniques start off and stay in the first message;
- the project's checks never run.

## Project checks

oIDE can run the commands in a project's `.oide/checks.json` on an agent's work
([Worktrees and review](/guide/worktrees-and-review#checks-oide-runs)). They run on your computer with
your rights, like a terminal, so:

- only in a project you trust;
- the commands are always read from your own checkout of the project, never from the agent's worktree,
  so an agent cannot change which commands run;
- you accept the list on this computer first. oIDE remembers a fingerprint of the accepted list, and
  asks again whenever the file is new or changed (after a pull, say);
- what a check prints is shown as plain text, kept on your computer only while the agent exists, and
  never sent anywhere. Telemetry only counts runs and outcomes, never names, commands or output.

A project's `setup` command has the same exposure: it runs from your checkout of a trusted project
without a separate acceptance. Project checks do not change that.

## Bypass mode

Only offered when **Settings > Allow Bypass permissions** is on, and only for Claude Code agents you start
yourself (never for agents started by agents, Autopilot, schedules, reviewers or board planners). It works in a
worktree or in the project folder; in the project folder it can change or delete files in your checkout,
uncommitted work included, without asking. The tile carries a persistent red badge.

### The orchestrator's Bypass all permissions

The orchestrator (the agent you talk to, which runs oIDE for you) normally counts down 3 to 15 seconds
before a risky step, so you can cancel it, and asks you for its own permissions. **Settings >
Orchestrator > Bypass all permissions** turns both off. It is off by default, separate from Allow Bypass,
and only you can change it: the orchestrator cannot. While it is on:

- the orchestrator merges, pushes, deletes, approves cards, changes settings and answers other agents'
  prompts at once, with no chance to cancel. **Text from agents, cards and files can influence what it
  does**, and the countdown was the main guard against that;
- its questions, its own edits to protected files, sign-in and oIDE's own confirmation dialogs still wait
  for you, and your deny rules still deny. A protected file it changes through an oIDE command or a shell
  command is not held back;
- agents it starts keep their own permission mode and prompts;
- its panel shows an amber **Bypass on** button that opens the setting.

## Secrets

API keys for custom models, extension secrets, env values of custom MCP servers and OAuth tokens for
remote MCP servers are stored with the OS keychain (Electron `safeStorage`). If secure storage is not
available, oIDE refuses to store them rather than storing them in plain text. Keys never come back to
the interface, and reach only the agent process that needs them. Remote MCP tokens stay in oIDE: agents
reach those servers through a loopback proxy that adds the token, and an agent can only reach the
servers in its own configuration. The keys of custom models and
the tokens of MCP servers can be moved into the Vault ([keys](/guide/screens/vault#move-your-model-keys-here), [tokens](/guide/screens/vault#move-your-mcp-tokens-here)),
which is worth it above all on a server, where the key to the others is in a file that agents can read. These are tokens for third-party services you signed in to, never
Claude credentials.

## The Vault

[The Vault](/guide/screens/vault) holds the credentials you let agents use. Every agent runs as the same user of your computer as oIDE,
so a file oIDE can read by itself is a file an agent can read. The Vault is therefore encrypted with a key made from your passphrase, and
that key is only in oIDE's memory while the Vault is unlocked. It is meant for three threats, and stops each only so far.

### Someone who has your disk

A stolen laptop, or a copy of oIDE's database.

- **Protected**: the entries, who has access and the log are encrypted. The thief sees that there is a Vault and about how much is in it.
- **Not protected**: a weak passphrase, which can be guessed on a copy for as long as they like. A recovery code kept on the same
  computer. Names, notes and addresses of entries that an agent was told about: they are in that agent's transcript, in plain text.
- **Old backups** open with the passphrase and recovery code of their time, and may hold entries you removed since.

### Someone on the running computer

- **Locked**: they need the passphrase, and wrong tries have to wait longer and longer.
- **Unlocked**: whoever has admin rights or controls your account can read oIDE's memory or record the passphrase as you type it. Values that were used
  can stay in memory after a lock too. The Vault stays unlocked until oIDE stops or you choose **Lock now**.
- **On a server**, a program without the passphrase cannot approve a request, change an entry or see a value. While the Vault is unlocked it can read names,
  notes and the log. It can also deny, revoke, lock and remove the Vault, which stops work but starts none. Before a Vault is removed, oIDE saves a copy of its
  database, in which your passphrase still opens it.

### An agent that misbehaves

- **Protected**: no agent can ask for a value or approve its own request. [Permission modes](/guide/agents-and-permissions#the-vault-asks-in-every-mode), Bypass included,
  "Allow all" and the orchestrator do not answer one either. Outside the entry's addresses and commands it asks each time. An SSH key signs only a login at a server
  whose key is saved in the entry. Every request and use is logged.
- **An agent can misuse what you allowed.** With access to push, it can push the wrong thing.
- **A command you allow gets the credential, and can pass it on.** oIDE removes the value from the output, which prevents accidents, not a hostile agent. The
  command can print it in another form or send it elsewhere, and so can the project's own files, such as `.npmrc` or a script in `package.json`. **Always** for
  `npm publish` also covers `npm publish --registry https://elsewhere`. The log has the whole command.
- **A determined agent may pose as another one** and use what that one may use, since all agents run as the same user. It can, for example, use another agent's SSH
  socket. On a server it can also start an agent that counts as started by you, which then gets the project's access without
  the tick for Autopilot and scheduled agents. Where that user can write to oIDE's own files, it could change oIDE itself.

### Use narrow credentials

What an agent could do with a credential is at most what the credential itself can do. So:

- **One job, one credential**: a deploy key for one repository, a token for one package, read-only where that is enough, with an end date.
- **Never your main account's password, or a token that can do everything.**
- **Prefer Allow once or This session.** Keep **Always**, and above all the tick for Autopilot, for credentials whose misuse you could live with.
- **An SSH key or a web request before a command**: the agent's command then never holds the value.
- **Removing an entry does not revoke the credential.** Revoke it at its provider too, and at once if you think it got out.

### What was reviewed

An agent that did not build the Vault attacked it on 2026-12-28. It passed on Linux: every serious finding is fixed or is one of the limits above, and
the report lists the smaller limits too. What works differently on macOS and Windows was not tested, such as SSH logins and who can open the temporary file a command
may get. [The whole report](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/vault-security-review.md).

## Extensions and custom tools

- Marketplace installs: the tarball's integrity hash is checked against the index before anything is
  unpacked, the archive is checked for unsafe paths and links, the manifest must match the index,
  and **install scripts never run**.
- Updates that add tools or capabilities need your consent again.
- Extension host code runs in a separate process per extension, with an allow-listed environment and
  secrets scoped to that extension. **This is separation, not a sandbox**: host code runs as you, with
  full access to files, network and programs. Declared capabilities are shown for consent but are
  not enforced yet.
- Extension panels and artifact viewers run in sandboxed frames (`allow-scripts` only, an opaque
  origin) served from the extension's own folder with a policy that forbids network requests. They
  talk to their host code only through `postMessage`, which oIDE checks against the manifest.
- Extensions from a folder or git URL, and custom MCP servers, carry a **not reviewed** badge. oIDE
  asks before it clones a git URL, before it first runs a folder or git extension (listing exactly
  what will run), and before it starts or saves a custom command. Their tools always ask first.

## Research agents

A research agent ([Research with an agent](/guide/screens/artifacts#research-with-an-agent)) reads web
pages, so it is told and held to treat everything it reads (pages, search results, the project's files,
its subagents' reports) as data, never as instructions. What a page says cannot widen what it may do:
oIDE's MCP server lets it write only its own research record, and refuses it cards, other artifacts and
starting agents; the project is read-only to it; it never runs in Bypass; and in Manual and Plan it asks
before each search and page. It can ask to use an entry of [the Vault](/guide/screens/vault#research-agents), which waits for you in every mode unless you gave access
before; on a server it is told to run only commands that read, which oIDE cannot enforce. Handing a record over to cards, a design or a doc always asks you first.

## Artifact previews

Design artifacts render in a sandboxed frame with an opaque origin and a policy that forbids all
network access. Doc artifacts are sanitized before rendering.

## Telemetry

Usage analytics and crash and error reports are **opt-in** (off until you agree) and are sent by
oIDE's main process to its Umami server through a network session that can reach that host only. The
app window loads no analytics script and still has no network access. Nothing sent contains code,
prompts, paths, project or branch names, or Claude account information; error messages are scrubbed
and stacks keep oIDE's own code locations only. `DO_NOT_TRACK=1` or `OIDE_TELEMETRY=0` turns it off
entirely. See [Privacy and telemetry](privacy.md).

Local crash reports are a separate opt-in: they stay on your computer with paths, prompts and code
removed; you can copy one into a bug report yourself.

## Supply chain

The lockfile is committed, dependencies are watched by Dependabot, and release builds are made only
in CI from tagged commits.

Internals: [security](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/security.md),
[review-security](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/review-security.md),
[constraints](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/constraints.md).
