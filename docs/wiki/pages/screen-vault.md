# Vault screen

The rail's key, directly under Source control (on a phone: the first row in More). Here the person makes the [Vault](vault.md), unlocks
and locks it, and replaces its recovery code. It does not show the entries, grants or log yet. While the status is `off` (without
`OIDE_VAULT_PREVIEW=1`) the rail, More and the command bar do not offer it.

Design: the oIDE design "Vault", `index.html`. Code: `apps/desktop/src/renderer/src/screens/Vault/`, `stores/vault.ts`. What the
commands do, the wait after wrong tries and the errors: [vault](vault.md#commands).

## What it shows

| Status | On the screen |
| --- | --- |
| `none` | "No vault yet" and Create vault… |
| `locked` | since when oIDE runs, the passphrase with Unlock, and "Forgot it? Use the recovery code" |
| `unlocked` | since when, Lock now, and Recovery › Replace code… |
| `refused: 'insecure'` | only "The vault needs HTTPS", whatever the state ([web mode](web-mode.md#https-or-localhost-for-the-vault)) |
| `off` | that it is not available: only a link from elsewhere (`ui_open`) leads here then |

"oIDE restarted at …" is left out when this window saw the Vault being locked: then a restart is not the reason.

## The dialogs

`VaultDialogs` (in `App.tsx`) is the one host, over every screen. **Another screen that needs the Vault open calls
`openVaultDialog('unlock')`** and follows `useVault`; the command bar's "Unlock the Vault…" does the same.

| Dialog | What it does |
| --- | --- |
| `create` | the passphrase twice, at least 12 characters, with a hint about strength; then the recovery code |
| `unlock` | the same form as on the locked screen (`UnlockForm`); closes when the Vault is unlocked anywhere |
| `recover` | the code and a new passphrase twice; closes like `unlock` |
| `replace` | the passphrase; then the new code |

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
- When the state changes and what had the focus is gone, the words that say the state get it ("Unlocked since 08:31").
- The dialogs' fields have no `autoFocus`: `Dialog` focuses the first one, and can then give the focus back when it closes.

## On a phone

The same screen and dialogs at full width, with 44px targets and 16px fields ([phone](phone.md)). The header has the title.

## Telemetry

The page view `/vault`, and `vault_created` and `vault_unlocked` from main ([telemetry](telemetry.md)). They answer whether people make
one and go on using it, so the screen has no event of its own.

Tests: `screens/Vault/Vault.test.tsx`, `components/frame/Rail.test.tsx`, `e2e/vault.spec.ts` (keyboard only, with a restart) and
`e2e/phone-vault.spec.ts` (touch, and a page over plain HTTP).
