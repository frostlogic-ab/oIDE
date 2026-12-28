## [2026-12-28] build | Answer a Vault request in Focus

An agent's request to use a Vault entry is shown and answered in Focus, in the ask card's place ([screen-focus › The Vault request](../pages/screen-focus.md#the-vault-request)): who asks, the whole command,
web request or host, an SSH server's keys, the reason marked as the agent's own words, and what oIDE does with the secret. Allow once, This session, Always… (with the passphrase) and Deny; on a server the
first Allow in a tab asks for the passphrase. It takes no answer in its first 700 ms, stays after the turn ended, and offers Unlock while the Vault is locked. The [Wall](../pages/screen-wall.md) only
shows that an agent asks, and Allow all skips it. New: `lib/visibleText.tsx`, `stores/vaultRequests.ts`. No new telemetry: main already sends `vault_request_decided`.
