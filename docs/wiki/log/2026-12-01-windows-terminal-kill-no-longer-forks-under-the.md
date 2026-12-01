## [2026-12-01] build | Windows terminal kill no longer forks under the runAsNode fuse

Umami reported an unhandled rejection in main on Windows (release 0.11.0):
`child_process.fork() is not supported when the runAsNode fuse is disabled`, from
`TerminalService.disposeAll` → node-pty `WindowsTerminal.kill` → `WindowsPtyAgent._getConsoleProcessList`.
node-pty forks a helper to list the processes attached to the pty's console; the packaged app has
the `runAsNode` fuse off, so the fork throws inside a Promise node-pty never catches. Every terminal
kill (tab close, quit) raised it, and the listed processes were never killed by pid.

`TerminalService` now replaces that lookup on each Windows pty (`guardWindowsPtyKill`) with a
`taskkill /T /F` of the shell's process tree and an empty list; node-pty still closes the pseudo
console after. Reproduced against the real node-pty with a throwing `fork` (1 rejection before,
0 after). See [desktop-shell](../pages/desktop-shell.md).
