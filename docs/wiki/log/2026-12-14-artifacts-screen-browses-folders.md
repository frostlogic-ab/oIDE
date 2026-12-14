## [2026-12-14] build | Artifacts screen browses folders

The Artifacts grid shows the folders of [ADR 0053](../../adr/0053-artifact-folders.md): a breadcrumb
(`Artifacts › Clients › Acme`, every segment a button), folder tiles before the artifacts with filtered counts
of everything below them, a search across every folder that shows each match's folder path, **New folder** in
inline rename, and new artifacts made inside a folder landing in it. The route's `folderId` makes Back and
Forward step through folders; an opened artifact keeps its folder; a folder deleted since falls back to the
root. No new telemetry: folder creation is already observed in main (`artifact_folder_created`). Pages:
[screen-artifacts › Folders](../pages/screen-artifacts.md#folders).
