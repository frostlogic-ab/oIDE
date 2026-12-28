## [2026-12-28] build | Files on a phone: whole project names, and room for search results

Three faults of the phone walkthrough in [Files](../pages/screen-files.md#on-a-phone). A project's name has its row to itself (two
lines when it needs them) and the branch menu stands under it while the project is open; New file and New folder are in the folder
menu only. The search folds its scope and globs behind one Options button, so two results are in view at 390 × 420, also with
Replace open. "A file or folder name must be provided" shows only once Enter was pressed on a missing name, on every screen size;
Enter there used to close the field. `phone-files.spec.ts` checks all three. No telemetry: only the layout changed.
