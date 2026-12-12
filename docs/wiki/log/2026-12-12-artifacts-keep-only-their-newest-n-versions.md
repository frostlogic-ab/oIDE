## [2026-12-12] build | Artifacts keep only their newest N versions

`ArtifactStore` now prunes old `.versions/<n>/` snapshots after every commit of every kind, not only
boards ([ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md), amending ADR 0004 and
ADR 0022). The keep count comes from a `keepVersions: () => number | 'all'` getter (default 50) that the
coming Settings › Artifacts card supplies; boards stay capped at 200. A pruned version gets one
"no longer kept" `ArtifactError` from `restore`, `readVersion`, `files` and `readFile`. Pages touched:
[artifacts.md](../pages/artifacts.md) (storage layout, options, API) and
[kanban-boards.md](../pages/kanban-boards.md) (the `BOARD_KEEP_VERSIONS` paragraph).
