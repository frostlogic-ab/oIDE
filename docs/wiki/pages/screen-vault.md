# Vault screen

The rail's key, directly under Source control (on a phone: the first row in More). Here the person makes the [Vault](vault.md), unlocks
and locks it, replaces its recovery code, and sees, adds, edits, replaces, shows, copies and removes its entries. On an entry they see who
has [access](#access), give it in advance and revoke it, and they read [the log](#the-log). The rail, More and the command bar
always offer it, also before there is a vault. For the person: [the guide](../../site/guide/screens/vault.md).

Design: the oIDE design "Vault", `index.html`, `access.html` and `log.html`. Code: `apps/desktop/src/renderer/src/screens/Vault/`, `stores/vault.ts`. What the
commands do, the wait after wrong tries and the errors: [vault](vault.md#commands).

## What it shows

| Status | On the screen |
| --- | --- |
| `none` | "No vault yet" and Create vault… |
| `locked` | since when oIDE runs, the passphrase with Unlock, and "Forgot it? Use the recovery code"; below it [who waits](#who-waits) and [Remove this vault…](#removing-the-vault) |
| `unlocked` | the tab Entries: since when, Lock now, [the open requests](#who-waits), [the entries](#the-entries), [Used by oIDE](#used-by-oide), and Recovery › Replace code…; the tab Log: [every row](#the-log) |
| `refused: 'insecure'` | only "The vault needs HTTPS", whatever the state ([web mode](web-mode.md#https-or-localhost-for-the-vault)) |

"oIDE restarted at …" is left out when this window saw the Vault being locked: then a restart is not the reason.

## Removing the vault

**Remove this vault…**, last on the locked screen, is for a vault nobody can open. The dialog (`RemoveVaultDialog` in `VaultDialogs.tsx`) says what is deleted and that a copy of the database is kept,
and takes the typed word `remove`. Then the screen shows "No vault yet", and a toast names the copy. It is not in the unlock dialog, and closes when the vault is unlocked or removed
elsewhere. What it does: [vault](vault.md#removing-it).

## Who waits

`Waiting.tsx`. Both lists are gone when nobody waits.

- **"Waiting for the vault · 3"** on the locked screen: each agent that `waitsOnVault`, the longest wait first, with its reason, project, how it was started (Autopilot, a schedule,
  another agent) and since when. The reasons come from `vault.listReasons`; those from before a restart are not known, and the row does without. No entry is named, since the names are encrypted. An agent that cannot start because [the key of its model](vault.md#where-a-models-key-is-securitymodel-keysts) or [the token of an MCP server](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts) is in the vault says which (`startNeeds`).
- **"Waiting for you · 1"** above the entries: each open request with the entry and what it is for. **Answer** opens the agent in [Focus](screen-focus.md#the-vault-request), the only place where it is
  allowed or denied. A form that is half filled asks first.
- **After an unlock**, here or in the dialog, a toast says what it did: "Vault unlocked. 2 agents carry on. 1 needs your answer." (`unlockedText` in `stores/vault.ts`, from
  [`agents`](vault.md#after-an-unlock)).

## The entries

`Unlocked.tsx`, with `useEntries.ts`: the entries, who has access and the last uses, read together and again after `vault.entryChanged`,
`vault.accessChanged` and a dropped event stream. **They are in no store**: the names are secret while the Vault is locked, and they go
with this part of the screen.

- **A row**: icon and name, the kind and "only" its hosts and commands, who has access ("oide and 1 agent", "2 projects", "No access
  given") and when it was last used. Without entries it says what to do. Damaged entries are counted below the list.
- **The panel** beside the list (`PANELS.vaultEntry`, on a phone a [sheet](phone.md#side-panels-are-sheets)) has one entry, the form for a new one, or the form to edit it.
- **Details** (`EntryDetails.tsx`): the note, where it can be used, an SSH key's public half with Copy, the value as dots with Show… and
  Copy…, and the last use with a link to the agent. An agent that was deleted is named without a link.
- **The tabs** are in the two `Tabs` lists of `Unlocked.tsx`: Entries and Log on the screen; Details, [Access](#access) and [Log](#the-log) on an entry.
  The tab of an entry stays while the person goes from entry to entry, and starts at Details when the panel opens. What can be done with an entry is on Details only.

## Used by oIDE

`UsedByOide.tsx`, below the entries: [what oIDE keeps in the Vault for itself](vault.md#system-entries). It is not there when there is nothing to show or to move. In no store, like the entries.

- **"Move your model keys here"** names the models and says what it means: after a restart, agents on them wait until the vault is unlocked; agents on the normal Claude Code sign-in start as before; old
  database backups may still hold the old copy. Nothing moves before **Move 2 keys**. On a server it asks for the passphrase first. When it fails it says why, and every key is where it was.
- **"Move your MCP tokens here"** is an offer of its own, with the names of the servers: after a restart, agents that use one wait, and while the vault is locked running agents cannot use a server they reach over the web. **Move 2 servers’ tokens**.
- **A row**: the model's name, "Model key · used by oIDE", the last use, **Log** (its own rows, opened below it) and **Remove…**, which asks first. There is no Show, Copy, access or place: a new key is entered in Settings › Models. For a server: "MCP token · used by oIDE", and Remove… says that it signs out; to sign in again, remove the server in the Marketplace and add it again.
- **A damaged one** says so with the name of its model or server, and can be removed.

## Adding an entry

`EntryForm.tsx`, one form for the four kinds. Its fields (`fields.tsx`) and rules (`draft.ts`) are shared with Edit and Replace. After saving, the panel shows the new entry.

**From another screen**: `navigate('vault', { add: true })` opens the screen with the form, as [setup's Vault step](setup.md#vault) does. `Unlocked.tsx` takes `add`
out of the route when it opens the form, so Back, Forward and a later visit show the list. While the Vault is locked it stays in the route, and the form opens after the unlock.

| Kind | Its value | Where it may be used |
| --- | --- | --- |
| Token | one hidden field | addresses, commands or both; the switch counts what is in the list that does not show |
| Login | user name, and a hidden password | the same |
| SSH key | **Generate a new key**, or paste a private key | addresses |
| File | text, at most 64 KB | commands |

- **A generated key is made when the entry is added** (`vault.makeSshKey`), so its public half is on the entry that opens then, not in
  the form as the design draws it. No key is left over when the form is cancelled.
- **Addresses and commands** are chips (`ChipsField`, [design system](design-system.md)). Text that is no chip yet is saved too.
- **Errors are at their field**, also those from main: a host or command it does not take (it switches to that list), what is wrong with
  a pasted key, and a Claude sign-in, at the field that holds one (`holdsClaudeSignIn` in the protocol, which main uses too).
- **A half-filled form asks before it goes**: with Close, Cancel, Escape or Back on a phone, another entry, and Lock now. Going to another
  screen or a lock from elsewhere drops it without asking, since what is typed may not be kept anywhere else.
- While main works the form stays.

**Values** are in the form's own state only, never in a store, a route, a toast or a log. The form is emptied when main has saved it, and
is gone with the panel. Their fields turn off autofill, password managers, automatic capitals and spell checking (`VALUE_FIELD`).

## What is done with an entry

Below the details: Remove…, Replace value… and Edit. Beside the value: Show… and Copy…. The dialogs are in `EntryDialogs.tsx`.

| Action | What it says | Passphrase |
| --- | --- | --- |
| **Edit** (`EditForm.tsx`, in the panel) | with a new host or command: who has access and can use it there once saved. Access for one use does not count | only with a new host or command |
| **Replace value** | access stays; where to end the old value ("Revoke it at npm too") | no |
| **Show** | that it is logged | each time |
| **Copy** | the same; of a login it copies the password | each time |
| **Remove** | who loses access, that the log is kept, that old backups may still hold the encrypted value, and where to end the credential | no |

- **Edit sends only what the person changed.** When another window changes the entry meanwhile, the open form follows (`follow` in
  `EditForm.tsx`): a field nobody touched here takes the new text, typed text stays, and hosts or commands added or removed here are
  added to or removed from the new list. So the form shows what Save will store. Main has the last word on the
  passphrase ([rules](vault.md#entries)). With changes it asks before it closes, like the form for a new entry.
- **An SSH key** is replaced with one oIDE makes (`vault.replaceSshKey`), whose public half then shows on the entry, or with a pasted one.
- **Where to end a credential** (`endItToo` in `parts.tsx`): on GitHub or at npm when all its places are there, at its one host, else "at
  its provider". Nothing is looked up.
- **A shown value hides** (`useShown.ts`) when the panel closes or Edit opens, when the Vault locks, when the window loses the focus or the
  page is hidden, when the entry changes, and after 30 seconds. If the window lost the focus while the passphrase was checked, nothing is shown.
- **A copied value** (`clipboard.ts`) is cleared after 60 seconds if it is still on the clipboard. On the desktop main does that
  ([`vault.clearCopied`](vault.md#entries)), since a page may read the clipboard only with the focus. In a browser the page does it, once it
  has the focus, and only when the browser already lets it read the clipboard (Chrome with that permission; not an iPhone or Firefox).
  Otherwise the message says that the value stays. A clipboard history, such as that of Windows, keeps its own copy.
- The browser gets the copy as a promise within the click: an iPhone refuses one that comes after the passphrase was checked.

## Access

The tab Access of an entry (`AccessTab.tsx`, words in `access.ts`). What access means and who is let in: [vault](vault.md#access).

- **A row** for each access: "All agents in oide" or the agent with its project, since when, when it was last used **through this
  access**, and the marks This session, Always, Once, and Autopilot and scheduled agents too. While a use is under way it says "connected now" (an
  SSH key) or "in use now". No event tells when an `ssh` ends, so the list is then read again every 5 seconds (`OPEN_POLL_MS`).
- Below: the hosts and commands the access covers, and what revoking does and does not undo.
- **Nobody has access**: that agents can ask, with Give access.
- Access whose stored row is damaged lets nobody in and is not listed.

**Give access** (`GiveAccess.tsx`) takes the place of the list in the panel:

| To | How long | Passphrase |
| --- | --- | --- |
| a project | always; the tick for Autopilot and scheduled agents is **off** at first | each time |
| one agent | this session | none on the desktop; on a server once in each browser tab |
| one agent | always | each time |

- On a server main answers `needs_proof` for a session: only then the field comes, and the next send calls `vault.confirmTab` first.
- Projects and agents that have access already say so in the list. Choosing such a project shows the tick as it is now, and giving again
  changes it. Agents that never get the Vault's tools (`mayUseVault`: the orchestrator, reviewers, triage, video export) are not offered.
- A chosen agent or project that goes away while the form is open leaves the choice empty: no other takes its place.

**Revoke** works at once, without a question. The message says who lost access and how many SSH connections were closed (for other kinds:
uses stopped). It never says that an agent lost access while other access still lets it in: its other one, or that of its project. When it
fails, the row stays and the message says that they can still use the entry. Each button names whose access it ends.

These messages hold the name of an entry, so they go through `vaultToast` (`stores/vault.ts`): they go when the Vault locks, and a later one
about the same access takes the place of the earlier one.

## The log

`VaultLog.tsx`: `EntryLog` is the tab Log of an entry, `WholeLog` that of the screen. Both show `LogRow.tsx`, by day, the newest first. Where
the rows come from: [vault](vault.md#the-audit-log-storevaultlog-vaultlogts).

- **One ask is one row** (`toItems` in `log.ts`): that it was asked, that nobody answered in time, the decision and the result are rows of
  their own in the log, joined by their `ask`. The row stands where the newest of them is.
- **A closed row**: time, agent, project, in the whole log the entry, the reason in quotes, the host or command, the decision, who made it
  ("by you", "from the access you gave") and the result. **Open**: who started the agent, its card or schedule, the whole reason and command,
  the decision with its date, the result, Open agent when the agent is still there (`lib/openAgent.ts`: a research or planning agent opens on its record or board), and Revoke access while the access that let it in still exists.
- **What the person or oIDE did** is a plain row: the Vault itself, an entry, access given in advance or revoked. An entry that is gone says "(removed)". So is what concerns [what oIDE keeps for itself](#used-by-oide): moved, saved, removed, and which agent started with it.
- **The agent's words and names are plain text** (`lib/visibleText.tsx`): control and direction characters show as marks, so a reason cannot
  look like something else.
- **Filters** for agent and project, in the whole log only. They offer everyone who is in the log, by the last name.
- **The check** (`vault.checkLog`) runs when a log opens: "Checked: no row was changed or is missing", or a warning with the times of up
  to three places. An entry's log says something only when there is a problem.
- **Pages** of 100 rows (`useLog.ts`), older ones with Show older. After `vault.logChanged` it reads the newest rows down to the ones it has.
- **New rows do not move what is read** (`keepPlace.ts`): the open row, the one with the focus or the first in view stays where it is. Only at
  the very top, with nothing open, do they push the list down.
- **The date of a decision** is that of the person's answer: from their own row, or, when that is on an older page or belongs to another ask, from
  the row's `access`.
- The focus stays in its row, also when the row moves to another day. After Revoke it goes to the row, since the button goes with the access.

## The dialogs

`VaultDialogs` (in `App.tsx`) is the one host, over every screen. **Another screen that needs the Vault open calls
`openVaultDialog('unlock')`** and follows `useVault`; the command bar's "Unlock the Vault…" does the same.

| Dialog | What it does |
| --- | --- |
| `create` | the passphrase twice, at least 12 characters, with a hint about strength; then the recovery code |
| `unlock` | the same form as on the locked screen (`UnlockForm`), with how many agents wait; closes when the Vault is unlocked anywhere |
| `recover` | the code and a new passphrase twice; closes like `unlock` |
| `replace` | the passphrase; then the new code |

- **Confirm that it is you** (`ConfirmTabDialog`), only on a server: a change to an entry in a tab that has not given the passphrase opens it over the
  form, and goes on once it is right (`asPerson` in `stores/vault.ts`). Cancel changes nothing. Creating, unlocking and recovering the Vault in the tab
  give the passphrase too, so it does not ask again there.
- **The recovery code is shown once.** Only Done closes it, after the tick; Escape and a click beside it do nothing. It stays when the
  screen below changes or another window locks the Vault. A reload loses it: Replace code… makes a new one.
- `create` and `replace` cannot be closed while main works, since the answer holds that code.

## Passphrases and codes

- They are in the fields' own component state, never in a store, a route, a toast or a log. The fields are emptied after a command
  worked, and are gone with their dialog or screen. A wrong passphrase stays in its field, selected, so typing replaces it.
- **`PassphraseField` is the one field for a passphrase.** Its text is with the form that shows it.
- `useVault` holds the status, which dialog is open, and whether this window saw the Vault being locked.

## The status

`connectVault()` follows `vault.changed`, and asks again when a dropped event stream is back. An answer that is older than the last
event does not replace it. `refused` comes only from this page's own `vault.status`, so an event does not clear it.

## Keyboard and screen reader

- Enter sends a form. A problem is at its field: `aria-invalid`, a linked text with `role="alert"`, and the focus in the field. What is
  about no field (no connection) is an alert below. Typing takes the error away.
- When the state changes and what had the focus is gone, the words that say the state get it ("Unlocked since 08:31"; `useStateFocus` in `stateFocus.ts`).
- The form opens with the focus on Kind (arrow keys choose). After saving, the words that say so get it. When the panel closes, the
  focus goes back to the entry's row or to Add entry. Edit starts at Name (on a phone at the form, so no keyboard opens), and Cancel goes
  back to Edit.
- After giving or revoking access the words that say who has it now get the focus. Give access opens at the chosen one of its two cards.
- The dialogs' fields need no `autoFocus`: `Dialog` focuses the first one, and gives the focus back when it closes.

## On a phone

The same screen and dialogs at full width, with 44px targets and 16px fields ([phone](phone.md)). The header has the title. An entry and
the form are full-width sheets. Toasts stand above the row of buttons at the lower edge of the panel (`PanelActions` in `parts.tsx` sets
`--toast-lift`, [phone](phone.md#the-frame)).

## Telemetry

The page view `/vault`, `vault_log_checked` when a log is opened, and `vault_created`, `vault_unlocked` and `vault_removed` from main ([telemetry](telemetry.md)). `vault_entry_added`, also from main,
says which kinds go in and whether oIDE made the key, and `vault_entry_managed` what is done with them later. `vault_access_given` and `vault_access_revoked` say whether people give access in advance and take it back. `vault_system_moved` says whether the offers to move the model keys and the MCP tokens are taken. They answer whether people make a Vault, fill it and go on using it, so the
screen has no event of its own.

Tests: `screens/Vault/Vault.test.tsx`, `screens/Vault/Entries.test.tsx` (each kind, and the form opened through the route; looks for a marker value in the page after saving), `screens/Vault/Manage.test.tsx` (each action, and when a shown value hides), `screens/Vault/Access.test.tsx` (both kinds of access, giving and revoking), `screens/Vault/Log.test.tsx` (both logs: each decision, filters, pages, damage), `screens/Vault/UsedByOide.test.tsx` (the offer, its rows, log and removal), `components/frame/Rail.test.tsx`, `e2e/vault.spec.ts` (keyboard only, with a restart; an agent uses an entry its project was given, and asks once that is revoked) and
`e2e/phone-vault.spec.ts` (touch, and a page over plain HTTP).
