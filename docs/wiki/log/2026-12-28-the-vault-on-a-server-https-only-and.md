## [2026-12-28] build | The Vault on a server: HTTPS only, and a passphrase per tab

The web server tells main whether a page came over HTTPS or localhost (`InvokeMeta.secure`, from `X-Forwarded-Proto` and `Host`).
Over plain HTTP every `vault.*` command but the status is refused (`insecure`), and the status says so. `vault.confirmTab` gives one
browser tab a proof for the passphrase: 12 hours, until the tab is gone for 2 minutes or the Vault locks. `VaultPerson.requirePerson`
is the one check for what only the person may do; no command uses it yet. No new telemetry: web mode sends none, and on the desktop
nothing new happens. Updated [vault](../pages/vault.md), [web-mode](../pages/web-mode.md), [security](../pages/security.md),
[ADR 0068](../../adr/0068-the-vault.md) and the guide for servers.
