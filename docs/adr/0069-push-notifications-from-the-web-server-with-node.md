# ADR 0069: Push notifications from the web server with Node's crypto

- Status: accepted
- Date: 2026-12-28
- Departs from: the build brief, which has desktop notifications only. Builds on [ADR 0025](0025-web-mode.md) (web mode);
  asked for by [ADR 0068](0068-the-vault.md) (a locked Vault on a server needs a person who is not looking at oIDE)

## Context
In web mode oIDE can tell a person something only while its page is open. A phone shows a notification of a closed page only
through Web Push: the browser hands the page an address at its maker's push service (Google, Apple, Mozilla, Microsoft), the
server sends encrypted messages there, and a service worker of the page shows them. The address comes from the page, so a
server that calls it can be pointed at its own network.

## Decision
1. **Web Push, through the browser maker's push service.** There is no other way to a closed page, and no server of oIDE's is
   involved. That service sees which server sends, to which device, when and how large a message is; not what it says.
2. **Node's crypto, no library.** Encryption (RFC 8291, `aes128gcm`) and the server's signature (VAPID, RFC 8292) are about
   forty lines on `node:crypto`. The `web-push` package would add dependencies for the same, and opens the connection itself,
   which is what point 4 must control. A test holds the encryption to the example in the RFC.
3. **One key pair per server**, made once, in `SecretStore` as `push:vapid`. Browsers subscribe to exactly that key: if it can no
   longer be read, a new one is made and the devices are removed, as nothing would reach them.
4. **Only public HTTPS addresses.** Port 443 of a host name, no IP address. At every send all addresses of the name must be public
   (`isPublicAddress`), and the connection goes to those very addresses, with no second lookup. Redirects are not followed.
5. **Fixed words.** A message is one of `PUSH_MESSAGES`; a caller names its kind and can pass no text. So no agent title, project or
   other content can get into one.
6. **Held, not queued.** During Do not disturb nothing is sent, nor later. At most 10 messages of a kind go out in an hour; the count is
   in the database, so a server that keeps restarting does not flood either.
7. **The service worker only shows notifications** and opens a screen on a tap. No `fetch` listener, no cache. It is registered
   when a person turns notifications on, and only in web mode. The page's content security policy did not change.
8. **Nothing is sent but the test** until a feature is built that sends something.

## Consequences
- The server needs outgoing HTTPS to the push services, and the person needs HTTPS (or localhost) and, on an iPhone or iPad, oIDE on
  the home screen. Settings › Notifications says which is missing.
- "Sent" means that the push service took the message. Whether it was shown is not known.
- The list of devices belongs to the server: everyone who uses it sees and can change it, and a message goes to every device.
- An agent on the server can read the key pair, as every secret in `SecretStore` ([ADR 0068](0068-the-vault.md)), and with the
  addresses in `oide.db` it could send a notification of its own. So a notification is a hint to look, never proof of anything.
- Push services are told a contact for the sender: the address of oIDE's public repository, nothing of the person's.

## Amendment (2026-12-28): alerts about the Vault
The first feature that sends something ([vault.md › On your phone](../wiki/pages/vault.md#on-your-phone)), which ends point 8. What changes:

- **Point 5**: a number of agents may be filled in, and nothing else. `send` takes a kind and that number. Which agent a tap leads to is not in the message; the window looks it up.
- **Point 7**: the worker also takes a notification away when the server says that it is over. Apple's push service gets no such message, since Safari ends the
  subscription of a site whose messages show nothing.
- Each device has a switch for these alerts, on by default.
