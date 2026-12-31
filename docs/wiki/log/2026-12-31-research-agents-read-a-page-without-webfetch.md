## [2026-12-31] build | Research agents read a page without WebFetch

A research agent's lead got "No such tool available: WebFetch": with a claude.ai sign-in Claude Code may offer its
built-in `web-fetch` subagent instead of WebFetch in the main conversation. The research contract, the brief and
`web_capture`'s refusal now name both ways to read a page ([research](../pages/research.md#reading-a-page-with-and-without-webfetch)).
The subagent stays on (no `Agent(web-fetch)` deny rule): it keeps page text out of the conversation that can use the Vault.
Permissions did not change; tests hold that its asks are answered like `web-researcher`'s.

Recorded on 2.1.358 with a new recorder scenario, `--research web-fetch`
([cli-integration](../pages/cli-integration.md#reading-a-page-without-webfetch)). The recorder's sanitizer now also
replaces the CLI's config folder (its name can identify an account) and drops usage per account scope. Telemetry: no
event; nothing the person does changed.
