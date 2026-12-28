## [2026-12-28] build | The Vault's audit log

`store.vault.log` (`packages/store/src/vault/log.ts`) keeps the Vault's log: encrypted rows, each with a keyed hash over the
row before it, and the newest row's number and hash kept encrypted beside them. `check` gives the times around each changed,
moved or missing row. Rows made while the Vault is locked wait in memory, and are lost if oIDE stops before the next unlock.
Schemas in `packages/protocol/src/vault.ts`; no field can hold a value. Nothing calls it yet. Updated
[vault](../pages/vault.md), [storage](../pages/storage.md) and [ADR 0068](../../adr/0068-the-vault.md).
