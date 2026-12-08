## [2026-12-08] build | Fix main: design-render Chromium tests on Ubuntu 24.04

CI on `main` (233abfd) failed in two places. The licence check had already been fixed on `main` by regenerating
`THIRD_PARTY_NOTICES.md`. The other failure was in the two real-Chromium tests in
`apps/desktop/src/server/design-render.test.ts`, which failed only on ubuntu-latest with "The design could not be
rendered." Ubuntu 24.04 restricts unprivileged user namespaces through AppArmor
(`kernel.apparmor_restrict_unprivileged_userns=1`). A Chromium without its own AppArmor profile then cannot start
sandboxed ("No usable sandbox!"). When that restriction is on, or the tests run as root, they now launch Chromium
with `--no-sandbox`, the same way the Docker image does (`OIDE_WEB_CHROMIUM_SANDBOX=off`, [web mode](../pages/web-mode.md)).
They still check what they are there for: the request routing and the dead proxy. A failed render now shows the
renderer's warnings and Chromium's stderr in the assertion message instead of a silent logger.
