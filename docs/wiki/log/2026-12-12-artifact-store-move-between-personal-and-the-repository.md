## [2026-12-12] build | Artifact store: move between Personal and the repository

`ArtifactStore.move(id, { location, projectId? })` moves an artifact between Personal (`app-data`) and its
project's repository (`repo`), keeping its id, title, kind, every version and its history. It copies the
folder into a dot-named temp folder in the destination root (no links, exclusive creates, works across
drives), renames it to a free slug, re-indexes, and only then removes the old folder; refusals are
`needs_project`, `same_location` and design-rule breaks. `artifacts.changed` gains `change: 'moved'`. The
IPC and the UI come in later cards. Store › Layout on disk and Store › API in
[artifacts.md](../pages/artifacts.md) describe it.
