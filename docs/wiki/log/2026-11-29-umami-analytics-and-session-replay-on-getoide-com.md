## [2026-11-29] build | Umami analytics and session replay on getoide.com

The website now loads the maintainers' Umami `script.js` (page views) and `recorder.js` (session
replay) from `data.frostlogic.se` on every page, via `head` in `docs/site/.vitepress/config.ts`,
under its own website id (not the app's). The site was previously analytics-free; the
[docs site](../pages/docs-site.md) and [telemetry](../pages/telemetry.md) pages now say the site is
the exception and is never joined with app telemetry. `PRIVACY.md` and the guide's privacy page
gained a "The getoide.com website" section, and their "no session recording" lines now say the app.
