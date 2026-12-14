## [2026-12-14] build | Artifacts screen: sort the grid and remember the last folder

The Artifacts grid gets a Sort select (Last edited, Name, Kind, Created; ties by id; folders first by name), kind
tabs with counts ("Designs 4"), and a remembered `{ sort, folderId }` in `viewStore.ts` (localStorage), so the rail
and Ctrl+K reopen the last folder; a deleted one falls back to the root, a route naming an artifact opens its folder.
Page: [screen-artifacts.md](../pages/screen-artifacts.md#sort-and-the-last-folder).
