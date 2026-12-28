## [2026-12-28] decision | A Vault nobody can open can be removed

The review's L7: a program on a server could make the Vault first, and nothing removed it; the same after losing both the passphrase and the
recovery code. The person chose one behaviour for the desktop and a server: **Remove this vault…** on the locked screen, with a typed word and no
passphrase. New command `vault.remove`: a copy of the database first (`Database.backup`), then every `vault_*` table is emptied, and agents that wait are
told. New limit L11: a program on a server can do it too. Telemetry: `vault_removed`. Updated [vault](../pages/vault.md),
[screen-vault](../pages/screen-vault.md), [the review](../pages/vault-security-review.md), [storage](../pages/storage.md),
[telemetry](../pages/telemetry.md) and [ADR 0068](../../adr/0068-the-vault.md).
