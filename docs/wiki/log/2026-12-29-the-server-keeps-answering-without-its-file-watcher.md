## [2026-12-29] build | The server keeps answering without its file watcher

New `e2e/web-watcher.spec.ts` (the built web server; the watcher process frozen with SIGSTOP, then killed) and a desktop test in
`e2e/reliability.spec.ts` ([reliability › Tests](../pages/reliability.md#tests)). They found an older bug, fixed here: a new agent's
worktree was never watched, nor was one after a restart of oIDE, so a file edited there by hand did not move the diff counts
(`AgentsService.openWorktree`, `test/integration/worktree-watch.test.ts`).

**The SIGCHLD check, by hand** (Linux x64 7.0, Node 24.24, the built web server, 4 projects and an agent's worktree open: 5 folders).
A throwaway script found the one thread of the watcher process in `poll()` by `/proc/<pid>/task/*/wchan`
(`poll_schedule_timeout`; `syscall` was not readable there) and signalled it alone with `tgkill`.

- **SIGCHLD: 24 sent, the watcher process replaced 0 times.** `SigCgt` was `0000000100004602`: SIGCHLD (bit 16) is not caught, and not
  in `SigIgn` either, so its default action, to ignore it, applies and `poll()` is not interrupted. This process starts no
  children. So SIGCHLD no longer does what the bug report describes, and these 24 signals alone do not test the recovery.
- **SIGUSR1, which that process does catch, sent the same way as a stand-in: 8 sent, replaced 8 times.** Each ended the thread
  with `Unable to poll: Interrupted system call`, the error of the bug report; `main.log` has `file watcher process lost`
  (`backend-error`, 5 folders) every time, and another process ran after 1, 2, 4, 8 and 16 s, from 1 s again after a quiet minute.
- **The server answered throughout**: 2,341 `/_oide/health` requests, all 200, the slowest 32 ms. A file edited afterwards moved the diff
  counts. A first run gave the same counts of signals and replacements; there one of 2,270 requests, all 200, took 2.5 s as measured by
  the script, which shared the machine with a test suite and blocked its own event loop.
