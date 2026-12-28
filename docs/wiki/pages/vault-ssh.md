# The Vault's SSH keys and SSH agent

`git` and `ssh` log in with a key that stays in oIDE's memory: oIDE speaks the SSH agent protocol, and `ssh` asks it to
sign. Code: `apps/desktop/src/main/services/vault/ssh/`. Related: [vault](vault.md), [security](security.md).

**The keys are used, the agent is not connected yet.** The [Vault's entries](vault.md#entries) make and read keys with `keys.ts`. No
agent gets the socket, and nothing reads keys from the Vault for it. The module holds no grants:
its caller decides which keys to list and whether to sign. Telemetry comes with the caller, since nobody can use this before.

## What it needs

- **OpenSSH 8.9 or later as the client** (`ssh -V`; February 2022). It is the first that tells the agent which server a
  session goes to. Older ones, and other SSH programs that do not, can list keys but every signature is refused. The
  server's version does not matter.
- **Linux and macOS**: a socket in a private folder (`0700`, the socket `0600`).
- **Windows**: a named pipe with a random name. Windows' own OpenSSH (`C:\Windows\System32\OpenSSH\ssh.exe`) opens one,
  going by its source, and must be 8.9 or later too. The `ssh` inside Git for Windows is another program and is not
  expected to: set git's `core.sshCommand` to `C:/Windows/System32/OpenSSH/ssh.exe`. **No login has been tried on Windows.** There
  the tests run `ssh-keygen` and `ssh-add` where Windows' OpenSSH is installed, and skip the login: `sshd` needs an administrator.

## Keys (`keys.ts`)

- `generateSshKey()`: a new Ed25519 key, and its private half as an OpenSSH key file for the Vault to keep.
- `readSshPrivateKey(text)`: a pasted key in OpenSSH's format or PEM (PKCS#8, PKCS#1, SEC1): Ed25519, ECDSA P-256, P-384
  and P-521, RSA of 2048 to 16384 bits. Lost or added line breaks are repaired. The two halves must belong together.
- `publicLine` is `<type> <base64> oide-vault`. The comment inside a pasted key is dropped.
- A refusal is an `SshKeyError` with a `code` (`not_a_key`, `public_key`, `has_passphrase`, `unsupported`,
  `rsa_too_small`, `damaged`) and a text for people. It never quotes the paste and has no `cause`: Node's own errors can.

## The agent (`agent.ts`)

`startSshAgent({ keys, maySign, log, dir })` gives `path` (for `SSH_AUTH_SOCK`), `closeConnections()` and `close()`.

It answers two requests, **list** and **sign**. Adding, removing, locking and anything unknown get the protocol's failure.
It signs only when all of this holds, in this order:

1. The connection is bound to one session: `ssh` sent the server's host key, the session id, and the server's signature of
   it (`session-bind@openssh.com`), and that signature is right. A failed or second binding is final for the connection.
2. The connection is not forwarded.
3. The key is one the caller lists.
4. The data is exactly the SSH login request with that key, for that session and, where it names one, that host key.
5. `maySign(key, hostKey)` answers `true`. It may wait for a person. The server has proved that it holds `hostKey`.
6. The signature type is SHA-2 for RSA. SHA-1 is refused.

So `ssh-keygen -Y sign` and signed git commits do not work with these keys.

- **Host certificates**: `hostKey` is the plain key inside. Who signed the certificate is not checked.
- **Limits**: 64 KB per message, 32 connections. A malformed message closes its own connection only.
- **Logs** are fixed sentences: no key, user name, host or message content.
- `closeConnections()` also ends a login that waits for `maySign`; it gets no signature. It cannot end an SSH session that
  has already logged in: `ssh` needs the agent only for the login.

## What it does not protect against

- **An `ssh -A` from a client older than 8.9**, or another program that forwards the socket: it does not say that the
  connection is forwarded, so a login from the far machine looks like a local one. `maySign` still gets the host key of
  the server it really goes to.
- **Other programs of the same OS user** can open the socket. Agents run as that user, so one can use another's socket if
  it finds the path.

## Sources

RFC 9987 (the agent protocol), RFC 4252 section 7 (the login request), OpenSSH's `PROTOCOL.agent`, `PROTOCOL` (3.1),
`PROTOCOL.key` and `ssh-agent.c`. The tests log in to a real local `sshd` with every kind of key, and were also run once
with Electron's Node, whose cryptography is BoringSSL.
