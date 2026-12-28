## [2026-12-28] build | SSH keys and an SSH agent for the Vault

`apps/desktop/src/main/services/vault/ssh/` makes and reads SSH keys and answers the SSH agent protocol for them, so `git`
and `ssh` can log in while the private key stays in oIDE's memory. It signs only the login of the session its connection is
bound to (`session-bind@openssh.com`, OpenSSH 8.9 or later) and asks its caller with the server's host key. Not connected to
the Vault or to agents yet; no login tried on Windows. New page [vault-ssh](../pages/vault-ssh.md); [vault](../pages/vault.md) links it.
