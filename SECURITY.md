# Security policy

oIDE runs coding agents that execute shell commands on your machine, so security reports matter.

Please report vulnerabilities privately through GitHub's "Report a vulnerability" (Security Advisories)
on this repository rather than in a public issue. Include steps to reproduce and the affected version.

In scope: the Electron app (main, preload, renderer), IPC validation, the oIDE MCP server and its
loopback endpoints, the extension host, installer and marketplace index checks, worktree and file path
handling, and anything that could expose credentials or bypass the permission prompt.

Reports about **the Vault**, which holds the credentials people let agents use, are very welcome: a way to read a value without
the passphrase, to approve a request as an agent, to use an entry without access or outside its addresses and commands, or to change
the log unnoticed. [Its security review](docs/wiki/pages/vault-security-review.md) lists what was tried and the limits we know of. It ran on Linux
only, so reports from macOS and Windows help most. Use made-up credentials, and never put a real one in a report.

oIDE never reads, stores or forwards Claude credentials. A report showing otherwise is critical. So is
any way for opt-in telemetry to send data before consent, after opt-out, or containing code, prompts,
paths or other content [PRIVACY.md](PRIVACY.md) says is never sent.
See [docs/wiki/pages/security.md](docs/wiki/pages/security.md) for the security model.
