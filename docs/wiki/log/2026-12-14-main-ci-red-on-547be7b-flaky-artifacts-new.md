## [2026-12-14] review | Main CI red on 547be7b: flaky Artifacts New folder test

CI run 49359086794 on `main` (547be7b) failed only in Unit tests (ubuntu-latest), on one test:
`Artifacts.test.tsx › Folders › New folder creates one in the current folder, in rename mode…`.
The test could not find the "Folder name" field within 1000 ms after New folder was clicked.

The merge at 547be7b (unarchive an agent from its kept branch) touches no Artifacts code, and the same
Artifacts code passed on ubuntu in the next two `main` runs (20cd086, 0e68670). Locally it passed in 3
full-file runs and 6 parallel runs of the Folders tests. So it is a flake, not a break: nothing on `main`
was changed or reverted. The flake is on the board as its own card ("Flaky: Artifacts.test.tsx 'New
folder creates one…'"). One suspect is the inline name field's blur handler in `FolderTiles.tsx`: a lost
focus saves the unchanged name and closes rename mode. See [screen-artifacts](../pages/screen-artifacts.md).
