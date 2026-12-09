## [2026-12-09] build | Local landing: a main merge that leaves the tree unchanged lands without a recheck

When main's new commits held only changes the agent's branch already had (the same edit on both sides),
`mergeMainIntoBranch` made a merge commit but the worktree's tree, and so its verified fingerprint, stayed the same.
The gate's recheck then published nothing new, and `followGate` ended in "oIDE could not check <title> again with
main merged in" (tracked `failed`), skipping work whose verified tree was exactly the merged tree.
`LocalLandingService.land` now reads the verified fingerprint again after merging main in: still the same, it goes
straight to the merge into main (whose `beforeMerge` still checks the fingerprint and that main's HEAD is in the
branch). A test in `local-landing.test.ts` covers it. See [verification](../pages/verification.md) (Local landing,
step 3).
