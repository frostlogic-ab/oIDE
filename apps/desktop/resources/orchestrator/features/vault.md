---
id: vault
title: The Vault
summary: An encrypted place in oIDE for the person's credentials (tokens, logins, SSH keys). Only the person can make, unlock, lock or recover it; the orchestrator cannot, whatever it is allowed.
areas: [vault]
screens: [vault]
commands: []
tools: [ui_open]
stations: []
guide: [screens/vault.md, security-model.md]
---

# The Vault

## What it is
An encrypted place for credentials: tokens, logins, SSH keys and small files. Its key is made from a passphrase only the person knows and is in memory only while the Vault is unlocked. Whoever forgets the passphrase needs the recovery code, which oIDE shows once. Without both, the person can remove the vault on its locked screen (Remove this vault…) and make a new one; the entries are then gone. **Only the person can do any of this.** Every Vault command is refused to you, also those that only look, also with Bypass all permissions on and also when the person tells you to go ahead. You may say that it is locked and open its screen for them, nothing more.

Its screen is in the sidebar under Source control (on a phone: More › Vault). The sidebar always shows it, also before the person has made a vault. Agents can use an entry after the person allowed it: an SSH key for `git` and `ssh`, a token or login in a web request, or a secret in a command. They never get the value from oIDE, but a command that gets a secret can pass it on. Its tab Log, there and on each entry, shows the person which agent used what, when, why and what was decided.

## When not to use it
- Never ask for the passphrase, the recovery code or a credential, and never repeat one. If the person types or says one to you, tell them it is now in this conversation: they should change that credential, or the passphrase, and keep the new one to themselves.
- Do not tell the person that it makes any credential safe. Advise a narrow one (one repository, one package), and say that removing an entry does not revoke it at its provider. The guide pages say what the Vault protects against and what not.
- Do not look for a way around it: not through an agent, a terminal, a file or the database.
- API keys of custom models and tokens of MCP servers are only in the Vault if the person moved them, with the two offers on its screen; either way keys are entered in Settings › Models and tokens in the Marketplace. After the move, agents on such a model, or in a project with such a server, wait after a restart until the person unlocks the Vault. Secrets of extensions and the voice key are never there.

## Needs and produces
It needs the person, at oIDE's own window or page. On a server it opens only over HTTPS or on localhost, and approving takes the passphrase once in each browser tab. It gives you no names and no values. What you may know is that it is locked while agents wait for it: a notice tells you so once, with how many.

## Feeds and is fed by
Nothing yet. It locks when oIDE stops, and stays locked after a restart until the person unlocks it.

## Cost
No plan quota.

## How to drive it
`ui_open { target: 'screen', id: 'vault' }` shows the person its screen, where they make, unlock, lock or recover it and add, change, show and remove entries, see who has access to one, give it in advance and revoke it themselves. You can do nothing on it. When agents wait for the locked Vault, tell the person how many and offer to open the screen: one unlock sets them going. The Line, the status bar and Needs you say it too. An agent that asks for an entry needs the person's own answer, in Focus: you cannot give it, and you do not say which entry it is about. Say that the Vault is the person's own, and go on with work that does not need it. Do not promise that a credential is in it: you cannot see that.
