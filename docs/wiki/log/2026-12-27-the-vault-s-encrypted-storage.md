## [2026-12-27] build | The Vault's encrypted storage

[ADR 0068](../../adr/0068-the-vault.md) records the Vault's decisions and format. `packages/store/src/vault/` holds
`VaultStore`: a random key wrapped by a passphrase (scrypt) and by a recovery code, and entries as AES-256-GCM blobs bound
to their row. Migration 20 adds its four tables. An agent on a server can read `SecretStore`'s key file, so the Vault shares
nothing with it. No commands or screens yet. New page [vault](../pages/vault.md); [storage](../pages/storage.md) updated.
