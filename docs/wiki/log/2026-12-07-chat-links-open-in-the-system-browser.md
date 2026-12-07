## [2026-12-07] build | Chat links open in the system browser

Clicking a link in an agent's chat did nothing for most sites. The chat Markdown sent the click to
`shell.openExternal`, which only accepts the short allow-list of hosts (github.com, claude.ai, …),
and the renderer swallowed the refusal. Agents link to anything (docs, localhost dev servers), so the
allow-list alone was the wrong gate for a link a person clicks.

New IPC command `shell.openLink` (`main/security/open-link.ts`): `http`/`https` only, no credentials
in the URL. An allow-listed URL opens at once. Any other URL opens only after main's own native
"Open link?" confirmation, which shows the site and the whole URL with hidden characters escaped.
Web mode asks the browser through the same confirmation override and opens a tab. Chat Markdown uses
it and shows a toast when a link is refused. New telemetry event `chat_link_opened` (`asked` only,
never the URL). Pages: [security](../pages/security.md), [screen-focus](../pages/screen-focus.md),
[telemetry](../pages/telemetry.md).
