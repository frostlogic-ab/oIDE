## [2026-12-23] build | spannercg: indexes are kept up to date

oIDE now runs `spannercg sync` in the main checkout of every indexed project: 30 seconds after its files went quiet, at most 5 minutes
after the first change, and once after a start (`extensions/spannercg/dist/sync.js` and `projects.js`). The status says "Syncing…",
"Up to date, last sync" with the time, or "Out of date since" with the error and Retry; oIDE tries again after 1, 5, then every 30 minutes.
`spannercg.autoSync` turns it off. Nothing goes to Cloud Spanner.

It is the only mechanism: agents' servers start with `--no-watch`, so upstream's own watcher is off.
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md) has a third amendment, with two new recordings in `raw/spannercg/no-watch/`.
The price is that an agent working in the main checkout sees its own edits in the graph later than before.

Tried by hand on Windows 11 with spannercg 0.1.19 and Claude Code, in the real app without a database
(`e2e/spannercg-worktree-real.spec.ts`): a function renamed in the main checkout was found by a new agent's `spannercg_search`. Not tried by
hand: publishing a sync to a real Spanner Omni (stand-in and earlier recordings only), macOS and Linux.

`builtin_extension_status` no longer counts routine work that starts again after it succeeded.

Pages: [extensions](../pages/extensions.md), [telemetry](../pages/telemetry.md).
