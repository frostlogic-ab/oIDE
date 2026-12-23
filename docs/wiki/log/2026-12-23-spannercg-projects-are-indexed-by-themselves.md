## [2026-12-23] build | spannercg: projects are indexed by themselves

With the CLI there and the database settled, oIDE now indexes every trusted project where spannercg is on, one after the other, in its
main checkout (`extensions/spannercg/dist/projects.js`). Each project shows waiting, indexing, indexed with the time, or failed with
spannercg's own error, with Cancel and Retry. **Set up spannercg** starts whichever of the CLI, the database and the index is
missing and answers at once. Nothing is published to Cloud Spanner by itself.
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md) has a second amendment.

Found on the way: an empty `SPANNERCG_REGISTRY_REPO_ID` keeps `index` local even with a `repoId` in `spannercg.json`, and the
name of a published database holds only 27 characters of the id.

Tried by hand on Windows 11 with spannercg 0.1.19 and Claude Code, in the real app (`e2e/spannercg-worktree-real.spec.ts`), without a
database: turning the extension on ended in "Indexed", git showed no new file, and an agent in a worktree got its source from
`spannercg_explore`. Not tried by hand: publishing to a real Spanner Omni (stand-in and earlier recordings only), macOS and Linux.
No new telemetry event: `builtin_extension_status` covers it.

Pages: [extensions](../pages/extensions.md).
