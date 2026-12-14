# ADR 0053: Artifact folders

- Status: accepted
- Date: 2026-12-14
- Departs from: the build brief's Artifacts screen (one flat library filtered by kind, project and search).
  Builds on ADR 0004 (an artifact is a folder with `artifact.json`), ADR 0037 (what is the person's own stays in
  oIDE's database, never in the artifact) and ADR 0011 (telemetry).

## Context
The Artifacts screen is one flat grid. With many designs, docs, whiteboards and boards there is no way to
organise them. People want folders: make one, nest one in another, rename it, drop artifacts into it.

An artifact lives either in a project's repository (`.oide/artifacts/<slug>/`, travelling by git) or in
Personal (`<app-data>/artifacts/`). Where it sits in someone's folders is that person's own way of keeping their
library, like their comment pins (`packages/store/src/artifact-pins.ts`) or their card approvals (ADR 0037).
Written into `artifact.json`, a folder would land in teammates' clones, churn the repo on every drag, and meet
folders the teammate never made.

## Decision
- **Folders live in oIDE's database only.** Two tables (migration 15): `artifact_folders (id, name, parent_id,
  created_at, updated_at)` and `artifact_folder_items (artifact_id PK → artifacts(id) ON DELETE CASCADE,
  folder_id → artifact_folders(id))`. Never in `artifact.json`, never under `.oide/artifacts/`; `ArtifactMeta`
  has no folder field. A repo artifact travels by git; its folder does not.
- **Library-wide, not per project.** Every folder shows under every project scope; the counts on a folder follow
  the screen's filters (kind, project, search).
- **Folders nest** through `parent_id`, at most **8 deep** (a top-level folder is depth 1) and at most **500
  folders** in all.
- **An artifact sits in at most one folder.** No row means the root. Moving an artifact between the repo and
  Personal (`artifacts.move`) or renaming it keeps its folder: the id stays, the row stays.
- **Names** are trimmed, 1–100 characters and unique among siblings, compared without case. Create gives a taken
  name ` 2`, ` 3`, …; rename and move refuse a taken name (`conflict`) so nothing is renamed behind the person's back.
- **Move refuses a cycle** (a folder into itself or one of its descendants) and anything that would put a folder
  past depth 8.
- **Deleting a folder never deletes artifacts.** In one transaction its artifacts and subfolders move to its
  parent (the root for a top-level folder); a subfolder whose name is taken there gets ` 2`, ` 3`, ….
- **Contract**: `artifacts.folders` → `{ folders, placement: Record<artifactId, folderId> }`,
  `artifacts.folderCreate`, `artifacts.folderRename`, `artifacts.folderMove`, `artifacts.folderDelete` and
  `artifacts.place { ids (≤ 500), folderId | null, via? }`. Each change sends `artifacts.changed { change: 'folders' }`.
  Unknown artifact ids are refused with `invalid_input`, unknown folders with `not_found`.
- **Telemetry**: `artifact_folder_created { nested }`, `artifact_folder_deleted { artifacts, subfolders }` (count buckets of what moved up) and `artifacts_filed
  { count bucket, via: drag | menu, to: folder | root }`. Never names or ids.

## Consequences
- Folders are per machine: a teammate who clones the repo sees the repo's artifacts at their root, and a second
  computer of the same person starts with no folders. That is the price of keeping the repo clean.
- An artifact deleted from the library (or a repo artifact whose folder vanished, dropped by the next rescan)
  loses its placement through the cascade. When it comes back (a branch switch back), it comes back at the root.
- The store enforces the limits, so a renderer bug cannot grow the tree without bound.
- The Artifacts screen (folder tiles, breadcrumb, drag and drop, context menus) and the agents' view of folders
  (`artifacts_list`, `artifacts_create`) build on this contract in later changes.

## Amendment (2026-12-14): agents see folders and file what they create

Agents make many artifacts (designs, docs, planning boards). Without folders, everything they make lands at the root
and the person files it by hand.

- `artifacts_list` gives each artifact `folder`: the path of names from the top (`"Clients/Acme"`, `""` at the root).
  Main reads it from the folders repo; it is never in `artifact.json`.
- `artifacts_create` takes an optional `folder` path. Existing folders are matched by name without case; missing ones
  are made with the store's name rules and limits (`ArtifactFoldersRepo.ensurePath`, all or nothing, before the
  artifact is created). The MCP server refuses an invalid path (an empty name, a backslash, a control character, a
  name over 100 characters, deeper than 8) with the reason, and creates nothing. `""` is the root.
- Without `folder`, the new artifact goes into the folder of the artifact the agent works on (its spec's `artifactId`,
  else the board of the card it was started for), else the root.
- Agents never move, rename or delete folders, or move artifacts between them: filing after creation stays the
  person's job.
- Artifact agents still create no artifacts (ADR 0017): the inheritance is in place for them, but `create` still
  refuses them today. Whether a design or doc conversation may create artifacts is a separate decision.
- Telemetry: `agent_artifact_filed { how: named | inherited, made_folders }`. Never a path, a name or an id.
