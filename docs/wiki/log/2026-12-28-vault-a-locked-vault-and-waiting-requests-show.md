## [2026-12-28] build | Vault: a locked Vault and waiting requests show wherever the person is

After a restart the [Vault](../pages/vault.md) is locked until the person enters the passphrase, and agents stood still unnoticed.

- One rule says who waits (`waitsOnVault`, `restsOnVault`), so the Line's key mark, the card "Vault locked, 3 agents wait", the status bar, More › Status, the dialog
  and the Vault screen say the same number. An agent whose turn is over with an open request counts under Needs you.
- Requests are answered in Focus only: the cards and the Vault screen lead there, since the reason must be read first.
- One notification per locked Vault and one per request, without the entry's name ([Telling the person](../pages/vault.md#telling-the-person)).
- `vault.listReasons` is new: the agents' reasons for the locked screen. The orchestrator hears that the Vault is locked, and cannot answer.
- `wall_line_chip_pinned` and `wall_line_answered` have values for it ([telemetry](../pages/telemetry.md)).
- `e2e/vault-waiting.spec.ts` covers a restart and the unlock from the card, on the desktop and on a phone.
