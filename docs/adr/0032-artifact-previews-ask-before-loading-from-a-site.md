# ADR 0032: Artifact previews ask before loading from a site

- Status: accepted
- Date: 2026-12-01
- Changes: the artifact preview's "no network at all" policy (`ARTIFACT_CSP`, SEC-18, and the
  default session's no-network proxy, SEC-33). Previews still load nothing from the web on their own;
  the user can now allow a site, once or always.

## Context
A design that pulls a web font from Google Fonts, an icon set from a CDN, or a picture from an image
host looked broken in oIDE: the preview's CSP (`default-src 'none'`, `connect-src 'none'`) and the
session proxy that goes nowhere blocked every request, silently. The only fix was to copy each asset
into the artifact. Browsers solve the same problem with a per-site permission prompt.

## Decision
- **Per-artifact CSP.** `artifactCsp(hosts)` (`main/services/artifact-network.ts`) adds each allowed
  host as `https://<host>` (default port only, no wildcards) to `script-src`, `style-src`, `img-src`,
  `font-src`, `media-src` and `connect-src`. `frame-src`, `worker-src`, `form-action`, `base-uri` and
  `default-src` stay `'none'`; the page keeps `sandbox allow-scripts`. With no hosts it is exactly the
  old `ARTIFACT_CSP`. Hosts are validated by `ArtifactHost` (`@oide/protocol`) everywhere they enter:
  IPC, settings, CSP and proxy builders.
- **Asking.** Every HTML page main serves starts with `<script src="/__oide/net.js">`
  (`withNetReporter`, right after `<head>`, else after the doctype). It listens for
  `securitypolicyviolation` on the directives a grant opens and posts
  `{ type: 'oide-blocked-host', host }` to the parent, once per https host. The full-size preview
  (`DesignFrame`, not the scaled detail pane or grid thumbnails) validates it with `PreviewNetMessage`
  and shows a bar: *This preview wants to load content from `<host>`*, with **Deny**, **Allow once**
  and **Always allow**.
- **Grants.** `ArtifactNetwork` in main owns them.
  - *Allow once*: in memory, for that artifact, until the view closes (`artifacts.forgetOnceHosts`)
    or oIDE quits.
  - *Always allow*: `settings.artifacts.allowedHosts`, for every artifact; removed in Settings ›
    Privacy › Artifact previews.
  - *Deny*: renderer only; that view stops asking about the host. Nothing is stored, so the next
    view asks again.
  After an allow the renderer reloads the frame (`no-store`), which main serves with the new CSP.
- **Proxy.** On desktop the default session keeps its dead proxy; `setPreviewHosts`
  (`security/hardening.ts`, `previewProxy` in `security/proxy.ts`) lists exactly the union of allowed
  hosts in `proxyBypassRules`, updated whenever it changes. Web mode has no proxy; the CSP alone
  applies there, as before.

## Consequences
- Designs that use web fonts, CDN images, styles or scripts render after one click.
- An allowed site sees the user's IP address and the requests the page makes; the bar says so. A
  page can make the bar name any host (it controls the message), but nothing is allowed without the
  user's click, and the host is shown as is.
- An allowed host is reachable by every frame in the default session as far as the proxy goes; each
  frame's own CSP still limits what it loads (the app window and extension panels allow no remote
  hosts), and WebRTC stays `disable_non_proxied_udp`, so only TCP TURN to an allowed host would pass.
- Grid thumbnails are rendered with the always-allowed hosts (the snapshot window gets the same CSP)
  and never ask.
- Plain `http:` assets, non-default ports, frames and workers stay blocked; the reporter does not ask
  about them.
- Telemetry: `artifact_host_answered` (`decision`: once, always, deny), never the host.
