# ADR 0044: Chat links open any http(s) site after a native confirmation

- Status: accepted
- Date: 2026-12-07
- Departs from: the build brief's security rule "navigation and `window.open` blocked (allow-listed URLs open in the system browser)", for links a person clicks in the chat only

## Context
Agents link to any site in their replies: library docs, issue trackers, a dev server on
`http://localhost`. The chat's Markdown sent every click to `shell.openExternal`, which opens only
allow-listed `https` hosts (`security/external.ts`: github.com, claude.ai, …) and refused the rest.
The renderer swallowed the refusal, so most chat links did nothing when clicked. Widening the
allow-list does not help: agents can link to any site. Dropping the check would let a compromised
renderer, or a link written by a prompt-injected agent, open any URL with no one seeing it first.

## Decision
A new IPC command, `shell.openLink` (`main/security/open-link.ts`), is used for links the person
clicks in the chat:

- Only `http:` and `https:` URLs, with no user name or password. Anything else is refused.
- An allow-listed URL opens in the system browser at once, the same as `shell.openExternal`.
- Any other URL opens only after main's own native confirmation, "Open link?". It shows the site and
  the whole URL, with hidden and reordering characters escaped (`safeDialogText`). Cancel is the
  default button. The renderer cannot skip it. In web mode the same confirmation is asked of the
  browser (the `confirmNative` override, ADR 0025), and the tab opens the link once it is confirmed.

`shell.openExternal`, window navigation and `window.open` keep the allow-list without a prompt.

## Consequences
- Chat links work for every web site and for local dev servers, with one click on a dialog for
  sites off the allow-list.
- A link can still go to a harmful site if the person confirms it. The dialog shows the real
  address, not the link text.
- Telemetry `chat_link_opened` (`asked` only, never the URL) shows how often links go off the
  allow-list, in case it should grow.

## Amendment 2026-12-28: links in a terminal, by touch
A tap on a link in a terminal opens it by the same rule: `shell.openLink` with `from: 'terminal'`. A phone has no other way to open
a CLI's sign-in link, and programs in a terminal write any URL, as agents do. `chat_link_opened` does not count these.
