## [2026-12-08] build | Design changes: what changed in a design between two versions

Main can now say what changed in a design between two kept versions: `designChanges` / `formatDesignChanges`
in `apps/desktop/src/main/services/design-changes.ts`, over IPC as `artifacts.designChanges { id, from, to? }`
(counts plus the Markdown an agent reads). Version notes in order, files added / removed / changed, a line
diff per text file, only the changed span of long minified lines, binary files listed with sizes. `lineDiff`
moved to the shared `line-diff.ts` (card-changes re-exports it). Documented in
[screen-artifacts](../pages/screen-artifacts.md) (History). Next: the Plan dialog hands it to the planner.
