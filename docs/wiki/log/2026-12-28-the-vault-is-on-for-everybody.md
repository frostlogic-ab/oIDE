## [2026-12-28] build | The Vault is on for everybody

[The security review](../pages/vault-security-review.md) passed on Linux, so the preview switch `OIDE_VAULT_PREVIEW`, the status `off` and `VaultService.requireOn` are gone.
The rail, More and the command bar always offer [the Vault](../pages/screen-vault.md). Until someone makes one, agents have the environment and tools
they had before: `test/integration/vault.test.ts` compares both, with and without a vault.

For people: a new guide page [Vault](../../site/guide/screens/vault.md); in [the security model](../../site/guide/security-model.md#the-vault) the three threats, the limits L2 and
L3 in plain words, and the advice to use narrow credentials; HTTPS and the lock after each update in [Run on a server](../../site/guide/run-on-a-server.md#open-the-vault-over-https);
permission modes in [Agents and permissions](../../site/guide/agents-and-permissions.md); and the Vault in `SECURITY.md`. The orchestrator's feature file names the two guide pages.
