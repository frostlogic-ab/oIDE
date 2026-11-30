## [2026-11-30] build | Click events on the getoide.com home page

The site had page views and session replay but no events, so Umami could not count download clicks
by platform, or Product Hunt and Discord clicks. `Landing.vue` now calls `window.umami.track` from
every button and link (download, download-menu, download-platform, product-hunt, discord, github,
docs, section, copy-command, theme-toggle), with fixed-label data only (`place`, `os`, `arch`,
`format`, `page`, ...). Programmatic calls rather than `data-umami-event` attributes, because the
tracker's attribute handler prevents the default click and would break VitePress's router. The
event table is on [docs site](../pages/docs-site.md); `PRIVACY.md`, the guide's privacy page and
[telemetry](../pages/telemetry.md) now mention the click events.
