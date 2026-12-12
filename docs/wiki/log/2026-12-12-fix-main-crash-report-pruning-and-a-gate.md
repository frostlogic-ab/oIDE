## [2026-12-12] build | Fix main: crash report pruning and a gate batch test that raced a loaded machine

`pnpm test` failed on main at 685713d with two timing faults that a loaded full run exposed.
Crash report pruning (`crash-reports.ts`) ranked summaries by file mtime: several written within the file
system's timer resolution share one, so the newest could be the one deleted. Summaries are now ranked by
file name, which starts with their time (the order `list()` shows); minidumps still go by mtime. The gate
batch test "a member sent a message during a batch that submits again…" slept a fixed 300 ms before expecting
the member's gate to be checking; now it waits for the gate to start, then checks it is still checking 300 ms
later, and always lets the held batch run go, so a failure no longer hangs the teardown. See
[reliability](../pages/reliability.md).
