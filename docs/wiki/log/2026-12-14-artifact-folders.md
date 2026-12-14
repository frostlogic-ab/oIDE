## [2026-12-14] decision | Artifact folders

[ADR 0053](../../adr/0053-artifact-folders.md): the artifact library gets folders, the person's own organisation,
kept in oIDE's database only (never in `artifact.json`, so a repo artifact travels by git without its folder).
Folders are library-wide, nest at most 8 deep, number at most 500; an artifact sits in at most one; deleting a
folder moves its artifacts and subfolders to its parent and never deletes an artifact. Migration 15 adds
`artifact_folders` and `artifact_folder_items`; `ArtifactFoldersRepo` (`@oide/store`) enforces the rules; the
protocol adds `artifacts.folders`, `folderCreate`, `folderRename`, `folderMove`, `folderDelete`, `place` and
change `folders` on `artifacts.changed`; main observes `artifact_folder_created`, `artifact_folder_deleted` and
`artifacts_filed`. The screen comes next. Pages: [screen-artifacts › Folders](../pages/screen-artifacts.md#folders),
[telemetry](../pages/telemetry.md).
