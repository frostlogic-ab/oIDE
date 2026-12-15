## [2026-12-14] build | Landing recheck after main merged in cleanly runs related tests only

The gate's recheck of Verified work whose only change since is main merged in cleanly (local landing's
`mergeMainIntoBranch` → `recheck`) ran the whole list, Test included (about seven minutes). A check may now declare
`relatedFiles: { command }` in `.oide/checks.json` (with `{files}`): on that recheck it runs only the tests related to
the files the branch changed against the merge base plus those main changed since the merge base the work was
Verified on; every other check runs whole. Too many files, a lockfile, the setup, the checks list or a test or build
config on either side runs the whole check. Never for a submit, a fix round, after a send-back, or for a fixer of a
failing main; the run goes alone and is never kept in `CheckedTrees`. Review and the card say
"Test: 14 related files (main merged in)". oIDE's own Test declares `pnpm vitest related --run --passWithNoTests
{files}`. The accept dialog now lists every command that may run (`rerunFiles` and `relatedFiles` too), and the
hash covers `relatedFiles.command`.

Pages: [verification](../pages/verification.md) (What a project declares, oIDE's own checks, Local landing › The
landing recheck), [telemetry](../pages/telemetry.md) (`checks_run.related_files`, shared with delta rounds).
