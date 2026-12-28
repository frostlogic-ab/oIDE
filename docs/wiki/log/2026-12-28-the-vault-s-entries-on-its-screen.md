## [2026-12-28] build | The Vault's entries on its screen

The Vault's screen lists its entries (where each may be used, who has access, last use), shows one in a panel beside the list, and adds
new ones of all four kinds; oIDE can make an SSH key and shows its public half to copy. New `ChipsField` in `packages/ui`. New command
`vault.listUses`, read from the audit log, for the last use of each entry; `vault.accessChanged` is sent after a use too. The check for a
Claude sign-in moved to the protocol (`holdsClaudeSignIn`), so the form can mark the field that held it. Entries and what is typed are in
no store. A generated key is made with the entry, so its public half is on the new entry and not in the form as designed. Updated
[screen-vault](../pages/screen-vault.md), [vault](../pages/vault.md) and [design-system](../pages/design-system.md).
