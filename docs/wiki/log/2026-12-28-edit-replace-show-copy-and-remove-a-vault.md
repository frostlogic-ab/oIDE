## [2026-12-28] build | Edit, replace, show, copy and remove a Vault entry

An entry in the Vault's panel can be edited, given a new value, shown, copied and removed, on desktop and phone. Edit takes the passphrase
only for a new host or command, and says who can then use the entry there. A shown value hides with the panel, a lock, the window's focus
or after 30 seconds. New commands: `vault.replaceSshKey` (another key made in main for the same entry) and `vault.clearCopied` (main takes
a copied value off the desktop's clipboard after a minute, since a page may read it only with the focus). A browser clears it itself where
it already may read the clipboard; elsewhere the message says that the value stays. New event `vault_entry_managed`. Updated
[screen-vault](../pages/screen-vault.md), [vault](../pages/vault.md) and [telemetry](../pages/telemetry.md).
