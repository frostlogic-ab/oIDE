## [2026-12-28] build | Vault alerts on your phone

On a server, devices with push notifications are told that the Vault is locked (once after a restart, once more with the first agent that waits)
and that an agent asks for access (all requests of a minute in one). New: `services/vault/push.ts` (`VaultPush`), three kinds in `PUSH_MESSAGES`
with a number of agents as the only thing filled in, `PushService.clear`, a switch for each device (migration 23, `push.setVaultAlerts`). A tap opens
the unlock dialog or the newest request in Focus, which the window looks up itself. Alerts go away once they are over, except on Apple's devices until
oIDE is opened there. No telemetry, as in all of web mode. Not checked on a real phone. Updated [vault](../pages/vault.md),
[web-mode](../pages/web-mode.md), [phone](../pages/phone.md), [security](../pages/security.md), [storage](../pages/storage.md),
[screen-settings](../pages/screen-settings.md) and ADR 0069 (amendment).
