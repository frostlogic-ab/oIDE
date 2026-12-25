## [2026-12-25] build | SpannerCG: no error or cloud offer for local-only users

A project said "Out of date since …" although its local index was right. spannercg 0.1.19 never clears its `push_dirty_deleted` list and copies it to the
database; at 2,645,081 characters the local Spanner Omni refused it (limit 2,621,440) on every sync, so Retry could not help. A copy that a database on
this computer refuses is now a note on an "Up to date" status, with **Rebuild index…** when a value is too large. **Connect to Cloud Spanner** is
offered only once `spannercg.cloudProject` or `spannercg.cloudInstance` is filled in.

See [extensions](../pages/extensions.md) and [ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), sixth amendment. No new telemetry:
`builtin_extension_status` counts the state, which is `ok` now.
