# The Vault

An encrypted place in oIDE for credentials: tokens, logins, SSH keys and small files. Agents will use an entry only with a
grant, and never see its value where oIDE can use it for them. Decisions and the exact format:
[ADR 0068](../../adr/0068-the-vault.md). Related: [storage](storage.md), [security](security.md).

**Built so far: the storage only.** There is no command, screen, grant, log or use by agents yet, and nothing in the app
calls it. Telemetry comes with the commands: nobody can use the Vault before those.

## Why not `SecretStore`

Agents run as the same OS user as oIDE. On a server they can read `oide.db` and the key file next to it, so anything
[`SecretStore`](storage.md#secrets-secretsts) encrypts is open to them. The Vault's key is made from a passphrase and is
never on disk unwrapped. The two share no code and no key.

## How it is encrypted

- A random 32-byte **vault key** encrypts every row with AES-256-GCM, a fresh nonce for each write.
- The header row holds that key twice, wrapped: with a key from the **passphrase** (`scrypt`, cost stored beside it) and with
  a key from the **recovery code** (HKDF; the code is 160 random bits).
- Each blob is bound to its table and row id. A changed blob, or one moved to another row, is refused as `damaged`.
- Besides the header, a row is an id or a number and one blob. Not even an entry's kind or time is readable.

Tables (migration 20): `vault_header`, `vault_entries`, `vault_grants`, `vault_log`. The last two are still unused.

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

- **Kinds**: `token` (`value`), `login` (`username`, `password`), `ssh-key` (`privateKey`, optional `publicKey`), `file`
  (`content`). Each has `name`, `note`, `hosts` and `commands`. A value is at most 64 KB as UTF-8.
- **While locked**, every read and write of entries throws `locked`.
- **Errors** are `VaultError` with a `code`. Their text names no name, note, host, value, passphrase or code, and they carry
  no `cause`.
- What needs a passphrase or code runs one at a time, since each try takes 128 MB and a few tenths of a second.
- While the Vault is open, a passphrase or code must unwrap the same key that is in memory. An agent that writes its own
  wrapped key into the header does not pass.

**Left to the callers** (the commands that come next): how strong a passphrase must be, the wait after wrong tries, that an
entry has at least one host or command and what those look like, and refusing Claude sign-in credentials (hard rule 3).

## SSH keys

`git` and `ssh` can log in with a key that stays in oIDE's memory: [vault-ssh](vault-ssh.md) (built, not connected to the
Vault or to agents yet). It needs OpenSSH 8.9 or later as the client; on Windows, only Windows' own OpenSSH.

## What it does not protect against

- A weak passphrase, guessed on a copy of the files; a recovery code kept on the same computer.
- Someone who controls the OS account while the Vault is open: the key is in oIDE's memory. Strings that held a passphrase
  or a value cannot be overwritten in JavaScript.
- An older copy of a row or of the database put back, or rows deleted.
- Old database backups: they open with the passphrase and code of their time, and may hold entries removed since. Revoke a
  removed credential at its provider too.

Tests: `packages/store/test/vault.test.ts`, which also searches the raw bytes of the database, its WAL file and a
`VACUUM INTO` copy for texts, passphrases, codes and the key.
