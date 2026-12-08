## [2026-12-08] build | Web mode: export a design as a PNG or PDF download

The web server had nothing to render a design with, so a design's Export was hidden in web mode. It now
renders in a headless Chromium on the server when one is installed (`OIDE_WEB_CHROMIUM`, or a usual install
path; the Docker image adds Debian's `chromium` behind `INSTALL_CHROMIUM`). This is a decision recorded as
an amendment to ADR 0025: rasterising in the browser cannot read the sandboxed preview frame, and a design
redrawing itself into a canvas loses fidelity and cannot make a PDF. Each export launches a fresh Chromium
over `--remote-debugging-pipe` with a temporary profile (`server/chromium.ts`, no new npm dependency). The
design opens on `https://design.oide.invalid`, its files are answered in-process with the artifact's CSP,
and everything else is failed or sent to a dead proxy (loopback included), except the artifact's allowed
hosts (`server/design-render.ts`). `artifacts.export` answers `download` (base64, at most 48 MB) when there
is no save dialog, and the browser saves it. The menu then shows Download PNG, Download full page PNG and
Download PDF (`data-export` on the app page's marker). Copy as image and Save files stay desktop-only.

Pages: [web-mode](../pages/web-mode.md#design-export), [artifacts](../pages/artifacts.md#export),
[screen-artifacts](../pages/screen-artifacts.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md).
