## [2026-12-29] build | One desktop notice for each Vault request

An agent with two open requests got the notice "waits for the Vault" a second time for the first one, once the second was answered
(card c_569znovy6z). `VaultWaitNotices` forgot a request as soon as the agent's summary named another. It now forgets one only when it
is over (`VaultAccess.isOpen`, asked only while the Vault is open), as `VaultPush` does for the alerts on a phone.

Page: [the Vault](../pages/vault.md#telling-the-person).
