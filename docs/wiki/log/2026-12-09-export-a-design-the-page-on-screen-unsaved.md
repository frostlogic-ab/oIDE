## [2026-12-09] build | Export a design: the page on screen, unsaved edits named, progress, Show in folder, 2x PNG

From the design usability review. Export used to render the entry page even while the Preview showed a
variation or another page, rendered the saved version without saying so, showed nothing for up to 30 s
but disabled items in a closed menu, and toasted only a file name.

- **The page on screen**: the Viewer sends `page` while the Preview shows a variation or a Canvas frame
  opened in Preview, and the items name it ("Export bold PNG"). A variation's file is named
  `<slug>-<variation>` (`exportBaseName`).
- **Unsaved edits named first**: each item's hint says "Exports v7, without your unsaved changes";
  choosing one asks Export v7, Cancel or Save and export (saves, then exports only if the save went through).
- **Progress**: a sticky "Exporting <title> as PNG…" toast at once and a spinner on More actions.
- **Show in folder**: `saved` now carries the full `path`; the done toast's Show in folder calls the new
  `artifacts.revealExport`, which main answers only for a path an export of this session wrote.
- **2×**: `scale: 2` for PNG and Copy as image (Export PNG at 2×, Download PNG at 2× in web mode). The
  desktop takes `Page.captureScreenshot` with a clip scale through main's own `webContents.debugger` on the
  hidden window; a zoom factor was tried and rejected because Chromium keeps it per origin (it stuck to the
  artifact's origin across windows and even across runs in a test app).
- Telemetry: `artifact_exported` gains `scale` and `page` (entry, variant, other); new
  `artifact_export_revealed`.
- `Menu` (packages/ui) sizes its list to its longest item (it sat on a 32px trigger, so it stayed at
  its 180px minimum and labels like "Export bold PNG at 2×" wrapped over the next row) and lets a row grow.
- Dev screenshots: `&click` may repeat (run in order), `&menuitem=<label start>` picks a menu item,
  `&draft=<text>` opens with unsaved entry edits, and the browser mock answers exports after
  `?exportDelay=<ms>`.

Pages: [artifacts](../pages/artifacts.md#export), [screen-artifacts](../pages/screen-artifacts.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md), [design-system](../pages/design-system.md).
