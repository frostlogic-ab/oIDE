## [2026-12-28] build | Vault on a phone: messages stand above the panel's buttons

On a phone a message ("Public key copied") lay over the buttons at the lower edge of the Vault's panel until it went. The row is now one
component, `PanelActions` in `screens/Vault/parts.tsx`, for an entry, Add an entry, Edit and Give access. On a phone it sets `--toast-lift`
to its height while it shows. What scrolls above the row (fields, choices) can still lie under a message. `e2e/phone-vault.spec.ts` checks
the buttons at 360 and 390px, and that the lift is gone at 1280px and after the panel closes. Pages: [the Vault screen](../pages/screen-vault.md), [phone](../pages/phone.md).
