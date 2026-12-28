## [2026-12-28] build | Push notifications from a server to a phone

Card c_bhqdsajjst, the way to send them; the next card uses it for the Vault. [Web mode › Notifications](../pages/web-mode.md#notifications)
describes it, [ADR 0069](../../adr/0069-push-notifications-from-the-web-server-with-node.md) has the decisions.

- New: `server/push.ts`, `server/web-app.ts` (manifest, icons, worker), Settings › Notifications in web mode, `push.*`, migration 21.
- Decided here: messages are fixed words picked by their kind; what Do not disturb holds is not sent later; the hourly count (10 of a
  kind) is in the database, as a server that keeps restarting could otherwise send "Vault locked" each time.
- Node writes `:80` into the Host header of an HTTPS request with a connection of its own; `defaultPort: 443` prevents it.
- Checked by hand: the TLS connection to the hosts of Google's and Mozilla's push services, and that a wrong certificate is refused.
- **Not tried on a real phone**, and no message went through a real push service.
