# ADR 0071: File watching runs in its own process

- Status: accepted (built and tested; `GitService` moves over to it in the next change)
- Date: 2026-12-29
- Departs from: the build brief, where main watches the checkouts itself. Same pattern as ADR 0045 (folder deletes) and
  ADR 0060 (speech): native work in a helper process, under Electron and in web mode (ADR 0025)

## Context
oIDE watches every checkout with `@parcel/watcher` (2.6.0), a native library, in its main process. On Linux the library has one
thread that waits for changes. A signal at the wrong moment ends it (`Unable to poll: Interrupted system call`), and what is left
of it can then block whoever closes it: the destructor waits for a thread that is gone. That caller was oIDE's main thread, so
the web server, with every agent on it, answered nothing for 11 hours. No JavaScript can interrupt a blocked native call.

## Decision
1. **A child process, one for all folders** (`main/watcher/`): `watch-worker.ts` is the only place the library runs,
   `watcher-process.ts` is main's side, a `WatchFn` like the one it replaces. It starts on the first subscribe.
2. **Not a worker thread.** A thread blocked in native code cannot be ended: `terminate()` waits for it. It would also share the
   library's process-wide state and locks with its replacement, and a native crash in it would still end oIDE.
3. **Main pings it** every 5 s and gives up after 20 s without any message. Silence is counted in pings sent, not in clock time, so
   a sleeping laptop or a busy main thread does not count against a healthy child.
4. **SIGKILL, by pid under Electron.** A blocked or stopped process never handles SIGTERM, which is what `child.kill()` and
   Electron's `utilityProcess.kill()` send. The child holds nothing that needs saving.
5. **An error of the library's thread is an error for all folders**: `Unable to poll`, `Unable to read` and `Error reading from
   inotify` (the text 2.6.0 has for a failed read). The child is killed before anything in it can block. Other errors, such as
   ENOSPC on one folder, stay with that folder.
6. **No restart of its own.** Each running subscription gets one `onError`, each starting one rejects with `WatcherLostError`, and
   the next subscribe starts a new child. `GitService.watchLost` already subscribes again with a growing wait; two backoffs would
   multiply.
7. **It ends with oIDE.** It ends when its channel closes. A blocked child does not notice that, so a small thread in it checks every
   second whether oIDE's pid, which main sends, still exists. `process.ppid` is not used: a utility process may have another parent.

Rejected:
- **Only spreading out the retries**, so that fewer backends are closed at the wrong moment: rarer, and still 11 hours when it hits.
- **Only a watchdog** that restarts oIDE when main hangs: it would end every running agent to repair a file watcher.

## Consequences
- A freeze or crash of the library costs at most about 25 s of missed changes; the caller then refreshes, as after any watcher error.
- One more process (a Node runtime) while a folder is watched, and each batch of paths crosses a process boundary.
- `unsubscribe` waits for the child, because Windows keeps a folder until its handle is closed, but at most the 20 s timeout.
- A subscribe has no time limit of its own: reading a very large folder takes as long as it takes. If only that call hangs while the
  child still answers pings, the folder stays unwatched until the child is replaced.
- The child gets only `SystemRoot` and `LD_LIBRARY_PATH` of oIDE's environment, so on Linux it may not find a `watchman` that is
  only on the person's PATH; the library then uses inotify.
