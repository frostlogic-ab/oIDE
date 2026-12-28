## [2026-12-28] review | Security review of the Vault

An agent that did not build the [Vault](../pages/vault.md) attacked it, on all ten points of the card. [The report](../pages/vault-security-review.md) has the
findings, how to repeat them, the limits that stay and the verdict (passed on Linux; the person accepted two medium limits, L2 and L3); the attacks are `test/security/vault.test.ts`.

Fixed: on a server, changing an entry needs the tab's proof as an approval does; access and entries that another program puts back in the database do not
count; a Claude sign-in in what an agent asks or has sent is refused; the web request card says that headers and body are not shown. The Vault stays off
without `OIDE_VAULT_PREVIEW=1`. Not tested: macOS, Windows and crash dumps. Proposed as a card: removing a Vault nobody can open.
