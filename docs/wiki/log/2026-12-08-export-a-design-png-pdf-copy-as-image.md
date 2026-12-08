## [2026-12-08] build | Export a design: PNG, PDF, copy as image, save files

A design's open view has Export items in its More actions: Export PNG (the Preview's size), Export full
page PNG, Export PDF, Copy as image and Save files to a folder… (`Viewer.tsx`, `exportDesign.ts`). They
are one command, `artifacts.export`: main renders the design in the hidden artifact window the thumbnails
and `artifact_capture` use (the artifact's own CSP; `exportArtifactPage`, which now shares the window's
lifecycle with the captures in `page-capture-window.ts`) and writes only where the user says in a native
save or folder dialog main shows itself; the input is strict, so a path from the renderer is refused. Save
files copies every file of the current version into a new folder (`<slug>`, then `<slug> (2)`, ...), never
into or over anything that exists. PDF is one page the size of the rendered page. Desktop only: the web
server has nothing to render with, so the items are hidden in web mode. Telemetry: `artifact_exported`
(format only).

Pages: [artifacts](../pages/artifacts.md#export), [screen-artifacts](../pages/screen-artifacts.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md).
