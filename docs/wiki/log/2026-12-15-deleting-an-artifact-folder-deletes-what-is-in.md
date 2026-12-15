## [2026-12-15] decision | Deleting an artifact folder deletes what is in it

[ADR 0053 amendment 2026-12-15](../../adr/0053-artifact-folders.md#amendment-2026-12-15-deleting-a-folder-deletes-what-is-in-it):
the person decided that deleting a folder deletes what is in it, so its subfolders and every artifact placed in
them go, in every project, not only what the filters show. The old move-up path is gone from `ArtifactFoldersRepo`
(`subtree` and `deleteEmpty` take its place). The new `artifacts.folderContents` preflight counts the whole subtree,
the repo artifacts and the busy ones. `artifacts.folderDelete` refuses with `busy` while anything is busy. Otherwise it
deletes each artifact as `artifacts.delete` does, then the folders deepest first, and keeps every folder that still
holds an artifact that failed. `DeleteFolderDialog` says exactly what goes (counts, the first 10 titles, the Source
Control note for repo artifacts, the busy ones). After a delete the screen clears the deleted artifacts' drafts and
leaves a deleted current folder for its parent. Bulk Delete… counts what the selected folders hold. The breadcrumb's
folder segments now open the folder's menu, so the folder you are in can be deleted. `artifact_folder_deleted` gains
`failed`, and `artifacts` now counts what was deleted. Pages:
[screen-artifacts › Deleting a folder](../pages/screen-artifacts.md#deleting-a-folder),
[telemetry](../pages/telemetry.md).
