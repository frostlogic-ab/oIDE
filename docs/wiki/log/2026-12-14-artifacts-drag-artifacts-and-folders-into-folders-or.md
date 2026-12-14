## [2026-12-14] build | Artifacts: drag artifacts and folders into folders or up to a parent

Artifacts grid: cards and folder tiles drag (`application/x-oide-artifacts`) onto a folder tile, a breadcrumb segment, an
"Up to <parent>" zone or the folder shown; refused drops (a folder into itself or a descendant, anything onto its own
folder) never highlight; a 700 ms hover opens a folder; the toast's Undo puts things back. `useFileDrop` ignores internal
drags. `artifacts.folderMove` takes an optional `via` for the new `artifact_folder_moved` event. Pages:
[screen-artifacts › Drag and drop](../pages/screen-artifacts.md#drag-and-drop), [telemetry](../pages/telemetry.md).
