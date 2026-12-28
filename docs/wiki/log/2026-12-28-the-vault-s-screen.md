## [2026-12-28] build | The Vault's screen

The Vault has its own item in the rail, directly under Source control, and is the first row in More on a phone; neither shows it
while it is off. Its screen makes the Vault, shows the recovery code once, unlocks, locks and recovers it, and replaces the code. One
dialog host in `App.tsx` (`openVaultDialog`) and one `PassphraseField`, for the screens that come later; passphrases and codes are in
no store. The orchestrator may open the screen with `ui_open`, nothing more. `TextField` takes `trailing`. New page
[screen-vault](../pages/screen-vault.md); updated [vault](../pages/vault.md), [desktop-shell](../pages/desktop-shell.md),
[phone](../pages/phone.md), [design-system](../pages/design-system.md), [orchestrator](../pages/orchestrator.md) and
[telemetry](../pages/telemetry.md).
