## [2026-12-09] build | Web mode Export says when Chromium's sandbox is unusable

On Ubuntu 23.10+ (AppArmor restricts unprivileged user namespaces), in Docker without a permissive
seccomp profile, or as root, the web server's headless Chromium exits at start with "No usable
sandbox!" and Export said only "The design could not be rendered.". `server/design-render.ts` now keeps
a tail of Chromium's stderr and, when a render fails after that line (or the as-root line), returns a
message naming `OIDE_WEB_CHROMIUM_SANDBOX=off` and logs a warning. [web-mode › Design
export](../pages/web-mode.md#design-export) explains the cause and both fixes. No telemetry change: the
failure still maps to the existing `export_failed` IPC error.
