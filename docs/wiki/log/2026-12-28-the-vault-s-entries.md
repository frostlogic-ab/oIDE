## [2026-12-28] build | The Vault's entries

`VaultEntries` and the commands `vault.listEntries`, `readEntry`, `addEntry`, `makeSshKey`, `editEntry`, `replaceValue`, `removeEntry`
and `reveal`, with the event `vault.entryChanged`. Every entry names the hosts or commands it may be used for (`places.ts` has the
matching). A new host or command, and each look at a value, takes the passphrase. Claude sign-ins are refused by their shape.
Each change is one transaction with its log row and overwrites what it replaces (`VaultStore.change`). Telemetry:
`vault_entry_added`. Updated [vault](../pages/vault.md), [vault-ssh](../pages/vault-ssh.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md) and [ADR 0068](../../adr/0068-the-vault.md).
